import { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { badRequest, conflict, forbidden } from '../../lib/httpError.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { activeFakaSnapshot, withFakaSnapshot } from '../../lib/runtimeSettings/fakaBridge.js'
import { accountStatus, isAccountBanned } from '../accountGovernance/status.js'
import {
  invalidateAccountSnapshot,
  readSnapshot,
  requireReadCapabilities,
} from '../xboardAccounts/bridgeQueries.js'
import { requireInstance } from '../xboardAccounts/settings.js'
import { callMediaCore, MediaCoreTransportError } from './coreClient.js'
import { generateAutoEmbyUsername, validateCustomEmbyUsername } from './embyUsernamePolicy.js'
import { ensureAndLockMediaPassInTx, recalculateAndEnqueuePolicyInTx } from './ledger.js'
import { publishWorkerWakeup } from '../../lib/workerWakeup.js'
import { DAY_MS, MEDIA_PASS_PROVIDER_ID } from './skuPolicy.js'

export const TG_BIND_GIFT_SKU = 'media_pass_30d'
export const TG_BIND_GIFT_DURATION_DAYS = 30

const TG_ID_RE = /^[1-9][0-9]{4,19}$/
const XBOARD_PROBE_BUDGET_MS = 3_000
const MAX_AUTO_USERNAME_ATTEMPTS = 12
const STALE_PENDING_RENAME_MS = 15_000
const PAID_ORDER_COOLDOWN_MS = 60_000

class GenerationStaleAbort extends Error {
  constructor() {
    super('ELIGIBILITY_GENERATION_STALE')
  }
}

export type SubscriptionEligibilityCheckResult =
  | { status: 'eligible'; source: 'xboard_live' | 'local_order' }
  | { status: 'confirmed_ineligible' }
  | { status: 'transient_unavailable'; errorCode: string }

export type TgBindGiftOutcome =
  | {
      granted: true
      passId: number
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
        | 'already_claimed_user'
        | 'already_claimed_tg'
        | 'already_has_pass'
        | 'paid_order_in_progress'
        | 'not_eligible'
        | 'transient_unavailable'
        | 'binding_mismatch'
        | 'generation_stale'
      errorCode?: string
    }

export async function hasExistingPassOrGrants(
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

/**
 * Checks whether `userId` has an in-flight (non-terminal) paid `media_pass` FulfillmentJob.
 * Used under `lockUserGovernanceInTx` to serialize first-time paid checkout with welcome-gift
 * onboarding and prevent duplicate concurrent first-provisioning orders.
 */
export async function hasOutstandingPaidMediaOrder(
  db: typeof prisma | Prisma.TransactionClient,
  userId: number,
  excludeOrderId?: number,
): Promise<boolean> {
  const job = await db.fulfillmentJob.findFirst({
    where: {
      providerId: MEDIA_PASS_PROVIDER_ID,
      status: { in: ['pending', 'needs_reconcile'] },
      ...(excludeOrderId !== undefined ? { orderId: { not: excludeOrderId } } : {}),
      order: { userId },
    },
    select: { id: true },
  })
  return job !== null
}

/**
 * Evaluate whether `userId` currently holds an active subscription.
 * Distinguishes `confirmed_ineligible` (safe for 5m cooldown) from `transient_unavailable`
 * (must be retried with bounded backoff instead of suppressed by cooldown).
 */
export async function evaluateActiveSubscriptionEligibility(
  userId: number,
  now: Date,
  options: { bypassSnapshotCache?: boolean } = {},
): Promise<SubscriptionEligibilityCheckResult> {
  const excludedLinkIds = new Set<string>()
  const probeDeadline = Date.now() + XBOARD_PROBE_BUDGET_MS
  let hadTransientUnavailable = false
  let lastTransientCode = 'XBOARD_UNAVAILABLE'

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
        return { kind: 'no_active_links' as const }
      }

      try {
        await requireReadCapabilities(instanceId)
      } catch {
        hadTransientUnavailable = true
        lastTransientCode = 'XBOARD_CAPABILITIES_UNAVAILABLE'
        return { kind: 'unavailable' as const }
      }

      for (const link of activeLinks) {
        if (Date.now() >= probeDeadline) {
          hadTransientUnavailable = true
          lastTransientCode = 'XBOARD_PROBE_BUDGET_EXCEEDED'
          break
        }
        try {
          if (options.bypassSnapshotCache) {
            invalidateAccountSnapshot(instanceId, link.xboardUserId)
          }
          const snap = await readSnapshot(instanceId, link.xboardUserId)
          if (snap.body && !snap.unavailable) {
            if (snap.body.subscription.status === 'active') {
              return { kind: 'active' as const }
            }
            excludedLinkIds.add(link.id)
          } else {
            hadTransientUnavailable = true
            lastTransientCode = 'XBOARD_SNAPSHOT_UNAVAILABLE'
          }
        } catch {
          hadTransientUnavailable = true
          lastTransientCode = 'XBOARD_SNAPSHOT_ERROR'
        }
      }

      return { kind: 'checked' as const }
    })

    if (xboardLive.kind === 'active') {
      return { status: 'eligible', source: 'xboard_live' }
    }
  } catch {
    // Xboard instance unconfigured or settings unavailable -> try local fallback cleanly.
    hadTransientUnavailable = false
  }

  const excludedIds = Array.from(excludedLinkIds)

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
    return { status: 'eligible', source: 'local_order' }
  }

  if (hadTransientUnavailable) {
    return { status: 'transient_unavailable', errorCode: lastTransientCode }
  }
  return { status: 'confirmed_ineligible' }
}

/**
 * Commit a one-time 30-day (500 GB) welcome pass in `awaiting_username` state and enqueue
 * a proactive `welcome_pick_username` Telegram notification so the user can choose a custom
 * Emby username (or click auto-generate) before first-time provisioning begins.
 */
export async function commitWelcomePassAwaitingUsername(input: {
  userId: number
  telegramId: string
  qualifyingSource: 'xboard_live' | 'local_order'
  eligibilityFence?: { checkId: number; generation: number; leaseToken: string }
  now?: Date
}): Promise<TgBindGiftOutcome> {
  if (!config.mediaPass.enabled) {
    return { granted: false, reason: 'disabled' }
  }
  const { userId, qualifyingSource, eligibilityFence } = input
  const telegramId = String(input.telegramId ?? '').trim()
  if (!TG_ID_RE.test(telegramId)) {
    return { granted: false, reason: 'invalid_telegram_id' }
  }
  const now = input.now ?? new Date()

  let outcome: TgBindGiftOutcome
  try {
    outcome = await prisma.$transaction(async tx => {
      await lockUserGovernanceInTx(tx, userId)

      if (eligibilityFence) {
        // Lock the eligibility check row FOR UPDATE before reading generation/leaseToken so a
        // concurrent tg_bind / faka_delivery bump cannot interleave and leave a stale grant committed.
        await tx.$queryRaw`SELECT "id" FROM "MediaGiftEligibilityCheck" WHERE "id" = ${eligibilityFence.checkId} FOR UPDATE`
        const fenced = await tx.mediaGiftEligibilityCheck.findUnique({
          where: { id: eligibilityFence.checkId },
          select: { generation: true, leaseToken: true, status: true },
        })
        if (
          !fenced ||
          fenced.generation !== eligibilityFence.generation ||
          fenced.leaseToken !== eligibilityFence.leaseToken ||
          fenced.status !== 'pending'
        ) {
          return { granted: false, reason: 'generation_stale' }
        }
      }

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
        select: { userId: true, telegramId: true },
      })
      if (claimed) {
        const isUserClaim = claimed.userId === userId
        if (eligibilityFence) {
          await tx.mediaGiftEligibilityCheck.updateMany({
            where: {
              id: eligibilityFence.checkId,
              generation: eligibilityFence.generation,
              leaseToken: eligibilityFence.leaseToken,
            },
            data: {
              status: isUserClaim ? 'skipped_user_claimed' : 'skipped_tg_claimed',
              leaseToken: null,
              leaseUntil: null,
              checkedAt: now,
              lastError: null,
            },
          })
        }
        return { granted: false, reason: isUserClaim ? 'already_claimed_user' : 'already_claimed_tg' }
      }

      if (await hasExistingPassOrGrants(tx, userId)) {
        if (eligibilityFence) {
          await tx.mediaGiftEligibilityCheck.updateMany({
            where: {
              id: eligibilityFence.checkId,
              generation: eligibilityFence.generation,
              leaseToken: eligibilityFence.leaseToken,
            },
            data: {
              status: 'skipped_existing_pass',
              leaseToken: null,
              leaseUntil: null,
              checkedAt: now,
              lastError: null,
            },
          })
        }
        return { granted: false, reason: 'already_has_pass' }
      }

      if (await hasOutstandingPaidMediaOrder(tx, userId)) {
        if (eligibilityFence) {
          await tx.mediaGiftEligibilityCheck.updateMany({
            where: {
              id: eligibilityFence.checkId,
              generation: eligibilityFence.generation,
              leaseToken: eligibilityFence.leaseToken,
            },
            data: {
              status: 'cooldown',
              nextAttemptAt: new Date(now.getTime() + PAID_ORDER_COOLDOWN_MS),
              leaseToken: null,
              leaseUntil: null,
              checkedAt: now,
              lastError: 'PAID_ORDER_IN_PROGRESS',
            },
          })
        }
        return { granted: false, reason: 'paid_order_in_progress' }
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
      const graceUntil = new Date(endsAt.getTime() + config.mediaPass.graceDays * DAY_MS)

      const updated = await tx.mediaPass.update({
        where: { id: pass.id },
        data: {
          expiresAt: endsAt,
          graceUntil,
          manualGraceUntil: null,
          effectiveQuotaBytes: pass.baseQuotaBytes,
          lifecycleState: 'active',
          provisioningState: 'awaiting_username',
          embyUsername: null,
          readyAt: null,
          provisioningErrorCode: null,
          provisioningStartedAt: null,
          delayNotifiedAt: null,
          adminAlertedAt: null,
          lastGrantSequence: seq,
          policyVersion: pass.policyVersion + 1,
        },
      })

      const grant = await tx.mediaEntitlementGrant.create({
        data: {
          passId: updated.id,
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
          passId: updated.id,
          grantId: grant.id,
          operationKey,
          qualifyingSource,
        },
      })

      // Enqueue proactive Telegram onboarding prompt so user picks an Emby username
      // (or clicks one-tap auto-generate) before provisioning starts.
      const baseWeb = config.frontendOrigin.replace(/\/+$/, '')
      await tx.mediaEntitlementOutbox.create({
        data: {
          eventId: `welcome-pick:${updated.id}:${grant.id}`,
          passId: updated.id,
          policyVersion: updated.policyVersion,
          eventType: 'welcome_pick_username',
          payload: {
            serviceNamespace: updated.serviceNamespace,
            userId,
            telegramId,
            durationDays: TG_BIND_GIFT_DURATION_DAYS,
            quotaBytes: updated.effectiveQuotaBytes.toString(),
            expiresAt: endsAt.toISOString(),
            webMediaUrl: `${baseWeb}/profile?tab=assets`,
          } as Prisma.InputJsonValue,
        },
      })

      if (eligibilityFence) {
        const fencedUpd = await tx.mediaGiftEligibilityCheck.updateMany({
          where: {
            id: eligibilityFence.checkId,
            generation: eligibilityFence.generation,
            leaseToken: eligibilityFence.leaseToken,
          },
          data: {
            status: 'granted',
            leaseToken: null,
            leaseUntil: null,
            checkedAt: now,
            lastError: null,
          },
        })
        if (fencedUpd.count !== 1) {
          throw new GenerationStaleAbort()
        }
      }

      return {
        granted: true,
        passId: updated.id,
        durationDays: TG_BIND_GIFT_DURATION_DAYS,
        quotaBytes: updated.effectiveQuotaBytes.toString(),
        expiresAt: endsAt.toISOString(),
        qualifyingSource,
      }
    })
  } catch (err) {
    if (err instanceof GenerationStaleAbort) {
      return { granted: false, reason: 'generation_stale' }
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target) ? err.meta.target.join(',') : String(err.meta?.target ?? '')
      return { granted: false, reason: target.includes('telegramId') ? 'already_claimed_tg' : 'already_claimed_user' }
    }
    throw err
  }

  if (outcome.granted) {
    publishWorkerWakeup('media_entitlement')
    logger.info(
      {
        userId,
        passId: outcome.passId,
        qualifyingSource: outcome.qualifyingSource,
        durationDays: outcome.durationDays,
        expiresAt: outcome.expiresAt,
      },
      'auto-granted TG-bind welcome media pass (awaiting username selection)',
    )
  }

  return outcome
}

/**
 * Check whether an Emby username is already taken in PostgreSQL (case-insensitive)
 * or in live Emby via media-core `/internal/username/check`.
 */
async function checkUsernameAvailableInCore(
  serviceNamespace: string,
  username: string,
  excludeUserId?: number,
): Promise<{ available: boolean; reason?: string }> {
  const reply = await callMediaCore<{ available?: boolean; reason?: string }>('/internal/username/check', {
    serviceNamespace,
    username,
    ...(excludeUserId ? { excludeUserId } : {}),
  })
  return {
    available: reply.available === true,
    reason: typeof reply.reason === 'string' ? reply.reason : undefined,
  }
}

/**
 * Acquire a PostgreSQL transaction-scoped advisory lock on a normalized lowercase
 * Emby username (strict DAG order: governance -> MediaPass -> embyUsername) so concurrent
 * onboarding (`embyUsername`) and live rename (`pendingRenameUsername`) reservations on the
 * same candidate across different columns can NEVER both succeed!
 */
async function lockNormalizedEmbyUsernameInTx(
  tx: Prisma.TransactionClient,
  username: string,
): Promise<void> {
  const key = `media-emby-username:${username.trim().toLowerCase()}`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

async function isUsernameTakenInPg(
  tx: Prisma.TransactionClient,
  username: string,
  excludeUserId?: number,
): Promise<boolean> {
  const rows = excludeUserId
    ? await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "MediaPass"
        WHERE (LOWER("embyUsername") = LOWER(${username}) OR LOWER("pendingRenameUsername") = LOWER(${username}))
          AND "userId" <> ${excludeUserId}
        LIMIT 1
      `
    : await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "MediaPass"
        WHERE LOWER("embyUsername") = LOWER(${username}) OR LOWER("pendingRenameUsername") = LOWER(${username})
        LIMIT 1
      `
  return rows.length > 0
}

async function reconcilePendingRenameFromCore(
  userId: number,
  serviceNamespace: string,
  expectedRenameGeneration: number,
  options: { requireNotPending?: boolean } = {},
): Promise<string | null> {
  const status = await callMediaCore<{ provisioned?: boolean; liveSynced?: boolean; embyUsername?: string | null }>(
    '/internal/principal/status',
    {
      serviceNamespace,
      userId,
      syncEmbyUsername: true,
    },
  )
  const liveName = typeof status.embyUsername === 'string' && status.embyUsername.trim()
    ? status.embyUsername.trim()
    : null
  if (!status.provisioned || !liveName || status.liveSynced !== true) return null

  await prisma.$transaction(async tx => {
    await lockUserGovernanceInTx(tx, userId)
    await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "userId" = ${userId} FOR UPDATE`
    const locked = await tx.mediaPass.findUnique({ where: { userId } })
    if (!locked) return
    if (locked.renameGeneration !== expectedRenameGeneration) return
    if (options.requireNotPending && locked.pendingRenameUsername) return
    await tx.mediaPass.update({
      where: { id: locked.id },
      data: {
        embyUsername: liveName,
        pendingRenameUsername: null,
        pendingRenameStartedAt: null,
        renameGeneration: locked.renameGeneration + 1,
      },
    })
  })
  return liveName
}

/**
 * Reserve a unique Emby username (user-chosen or collision-free auto-generated) for:
 * - `awaiting_username`: transitions to `provisioning` and enqueues `provision_and_sync`
 * - `ready`: live-renames the existing Emby account in media-core & updates PostgreSQL
 *   (underlying PikPak root path `Users/mn_<uid>` and libraries remain untouched).
 */
export async function setOrRenameEmbyUsername(input: {
  userId: number
  mode: 'custom' | 'auto'
  username?: string
  expectedAction?: 'onboard' | 'rename'
  now?: Date
}): Promise<{
  action: 'provisioning_started' | 'renamed' | 'unchanged'
  embyUsername: string
  provisioningState: string
}> {
  if (!config.mediaPass.enabled) {
    throw badRequest('媒体服务暂未启用')
  }
  const { userId, mode, expectedAction } = input
  const now = input.now ?? new Date()

  if (await isAccountBanned(userId)) {
    throw forbidden('账号已被封禁，无法操作媒体账号')
  }

  const passSnapshot = await prisma.mediaPass.findUnique({
    where: { userId },
    select: {
      id: true,
      serviceNamespace: true,
      lifecycleState: true,
      provisioningState: true,
      embyUsername: true,
      pendingRenameUsername: true,
      pendingRenameStartedAt: true,
      renameGeneration: true,
      expiresAt: true,
    },
  })
  if (!passSnapshot) {
    throw badRequest('尚未拥有媒体通行证，无法设置 Emby 用户名')
  }
  if (
    !passSnapshot.expiresAt ||
    passSnapshot.expiresAt.getTime() <= now.getTime() ||
    ['purging', 'purged'].includes(passSnapshot.lifecycleState)
  ) {
    throw conflict('媒体通行证未生效或已到期，暂无法设置或修改 Emby 用户名')
  }

  // Case 1: Initial onboarding (`awaiting_username`)
  if (passSnapshot.provisioningState === 'awaiting_username') {
    if (expectedAction === 'rename') {
      throw conflict('媒体账号尚未完成首次开通，请先完成用户名初始化')
    }
    if (mode === 'custom') {
      const validated = validateCustomEmbyUsername(input.username)
      if (!validated.ok) throw badRequest(validated.message)
      const desired = validated.username

      // Live pre-check against Emby so collisions with untracked Emby accounts fail fast.
      try {
        const coreCheck = await checkUsernameAvailableInCore(passSnapshot.serviceNamespace, desired, userId)
        if (!coreCheck.available) {
          throw conflict('该 Emby 用户名已被占用，请换一个')
        }
      } catch (err) {
        if (err instanceof MediaCoreTransportError) {
          throw conflict('媒体服务暂时无法校验用户名，请稍后重试')
        }
        throw err
      }

      const result = await reserveUsernameAndEnqueueProvision(userId, desired, false, now)
      publishWorkerWakeup('media_entitlement')
      return result
    }

    // `mode === 'auto'`: collision-free generation verified against BOTH PG UNIQUE & live Emby!
    for (let attempt = 0; attempt < MAX_AUTO_USERNAME_ATTEMPTS; attempt += 1) {
      const candidate = generateAutoEmbyUsername()
      try {
        const coreCheck = await checkUsernameAvailableInCore(passSnapshot.serviceNamespace, candidate, userId)
        if (!coreCheck.available) continue
      } catch (err) {
        if (err instanceof MediaCoreTransportError) {
          throw conflict('媒体服务暂时繁忙，请稍后再试')
        }
        throw err
      }
      try {
        const result = await reserveUsernameAndEnqueueProvision(userId, candidate, true, now)
        publishWorkerWakeup('media_entitlement')
        return result
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          continue
        }
        throw err
      }
    }
    throw conflict('自动生成唯一用户名暂时冲突，请重试或输入自定义用户名')
  }

  // Case 2: Already provisioned (`ready`) -> single-flight live rename with pending reservation & recovery!
  if (passSnapshot.provisioningState === 'ready') {
    if (expectedAction === 'onboard') {
      throw conflict('账号已完成首次用户名设置，如需改名请点击「修改用户名」重新发起')
    }
    if (mode !== 'custom') {
      throw badRequest('账号已开通，修改用户名请直接输入新的自定义名称')
    }
    const validated = validateCustomEmbyUsername(input.username)
    if (!validated.ok) throw badRequest(validated.message)
    const desired = validated.username

    // Self-heal stale pending rename left by an earlier crash/timeout before starting a new rename.
    if (passSnapshot.pendingRenameUsername) {
      const ageMs = passSnapshot.pendingRenameStartedAt
        ? now.getTime() - passSnapshot.pendingRenameStartedAt.getTime()
        : STALE_PENDING_RENAME_MS + 1
      if (ageMs < STALE_PENDING_RENAME_MS) {
        throw conflict('已有改名请求正在处理中，请稍候数秒后再试')
      }
      try {
        await reconcilePendingRenameFromCore(userId, passSnapshot.serviceNamespace, passSnapshot.renameGeneration)
      } catch (recErr) {
        logger.error({ err: recErr, userId }, 'failed to reconcile stale pending Emby rename from media-core')
        throw conflict('上一次改名结果仍在同步核验中，请稍后重试或联系管理员')
      }
    }

    // Phase 1: Atomically reserve `pendingRenameUsername` in PostgreSQL without overwriting confirmed `embyUsername`!
    const reservation = await prisma.$transaction(async tx => {
      await lockUserGovernanceInTx(tx, userId)
      if ((await accountStatus(userId, tx)) === 'banned') {
        throw forbidden('账号已被封禁，无法修改用户名')
      }
      await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "userId" = ${userId} FOR UPDATE`
      const locked = await tx.mediaPass.findUniqueOrThrow({ where: { userId } })
      if (locked.provisioningState !== 'ready') {
        throw conflict('账号当前状态暂不支持改名，请稍后重试')
      }
      if (!locked.expiresAt || locked.expiresAt.getTime() <= now.getTime()) {
        throw conflict('媒体通行证已到期，请续费后再修改用户名')
      }
      if (locked.pendingRenameUsername) {
        throw conflict('已有改名请求正在处理中，请稍候数秒后再试')
      }
      if (locked.embyUsername && locked.embyUsername.toLowerCase() === desired.toLowerCase()) {
        return { kind: 'unchanged' as const, currentUsername: locked.embyUsername }
      }
      await lockNormalizedEmbyUsernameInTx(tx, desired)
      if (await isUsernameTakenInPg(tx, desired, userId)) {
        throw conflict('该 Emby 用户名已被其他用户占用，请换一个')
      }
      const nextRenameGen = locked.renameGeneration + 1
      try {
        await tx.mediaPass.update({
          where: { id: locked.id },
          data: {
            pendingRenameUsername: desired,
            pendingRenameStartedAt: now,
            renameGeneration: nextRenameGen,
          },
        })
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw conflict('该 Emby 用户名已被其他用户占用，请换一个')
        }
        throw err
      }
      return {
        kind: 'reserved' as const,
        previousUsername: locked.embyUsername,
        renameGeneration: nextRenameGen,
      }
    })

    if (reservation.kind === 'unchanged') {
      return {
        action: 'unchanged',
        embyUsername: reservation.currentUsername,
        provisioningState: 'ready',
      }
    }

    const { previousUsername, renameGeneration } = reservation

    // Phase 2: Apply rename in Emby via media-core with expectedOldUsername guard;
    // finalize on success, clear pending ONLY on definite rejection, or reconcile live ground truth on ambiguous errors!
    try {
      const reply = await callMediaCore<{ ok?: boolean; embyUsername?: string; code?: string }>(
        '/internal/principal/rename',
        {
          serviceNamespace: passSnapshot.serviceNamespace,
          userId,
          ...(previousUsername ? { expectedOldUsername: previousUsername } : {}),
          newUsername: desired,
        },
      )
      if (reply.ok !== true) {
        throw new MediaCoreTransportError(reply.code ?? 'RENAME_FAILED', '修改 Emby 用户名失败')
      }
      const actualName =
        typeof reply.embyUsername === 'string' && reply.embyUsername.trim()
          ? reply.embyUsername.trim()
          : desired

      await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "userId" = ${userId} FOR UPDATE`
        await tx.mediaPass.updateMany({
          where: { userId, renameGeneration },
          data: {
            embyUsername: actualName,
            pendingRenameUsername: null,
            pendingRenameStartedAt: null,
            renameGeneration: renameGeneration + 1,
          },
        })
      })

      return {
        action: 'renamed',
        embyUsername: actualName,
        provisioningState: 'ready',
      }
    } catch (err) {
      const definiteNoMutation =
        err instanceof MediaCoreTransportError &&
        ['USERNAME_TAKEN', 'PROTECTED_PRINCIPAL', 'RENAME_STATE_MISMATCH', 'INVALID_REQUEST', 'PASS_NOT_ACTIVE', 'PRINCIPAL_NOT_FOUND'].includes(
          err.code,
        )

      if (definiteNoMutation) {
        // Definite rejection BEFORE Emby mutation: clear pending reservation cleanly (surface any DB error!).
        await prisma.$transaction(async tx => {
          await lockUserGovernanceInTx(tx, userId)
          await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "userId" = ${userId} FOR UPDATE`
          await tx.mediaPass.updateMany({
            where: { userId, renameGeneration },
            data: { pendingRenameUsername: null, pendingRenameStartedAt: null },
          })
        })
        if (err.code === 'RENAME_STATE_MISMATCH') {
          await reconcilePendingRenameFromCore(userId, passSnapshot.serviceNamespace, renameGeneration, {
            requireNotPending: true,
          }).catch(recErr => {
            logger.warn({ err: recErr, userId }, 'failed to sync username after RENAME_STATE_MISMATCH')
          })
          throw conflict('用户名状态已变化，已同步最新名称，请重试')
        }
        if (err.code === 'USERNAME_TAKEN') {
          throw conflict('该 Emby 用户名已被占用，请换一个')
        }
        if (err.code === 'PROTECTED_PRINCIPAL') {
          throw forbidden('该受保护账号不支持通过机器人自助改名')
        }
        throw err
      }

      // Ambiguous transport/timeout/5xx outcome: query live Emby ground truth BEFORE deciding rollback vs commit!
      try {
        const reconciledName = await reconcilePendingRenameFromCore(
          userId,
          passSnapshot.serviceNamespace,
          renameGeneration,
        )
        if (reconciledName && reconciledName.toLowerCase() === desired.toLowerCase()) {
          return {
            action: 'renamed',
            embyUsername: reconciledName,
            provisioningState: 'ready',
          }
        }
      } catch (recErr) {
        logger.error(
          { err: recErr, origErr: err, userId, desired, renameGeneration },
          'ambiguous Emby rename could not be reconciled immediately; pendingRenameUsername kept for recovery',
        )
      }
      throw err
    }
  }

  throw conflict('你的 Emby 账号正在开通处理中，请稍候数秒待开通完成后再修改用户名')
}

async function reserveUsernameAndEnqueueProvision(
  userId: number,
  desiredUsername: string,
  autoGenerated: boolean,
  now: Date,
): Promise<{
  action: 'provisioning_started'
  embyUsername: string
  provisioningState: string
}> {
  try {
    return await prisma.$transaction(async tx => {
      await lockUserGovernanceInTx(tx, userId)
      if ((await accountStatus(userId, tx)) === 'banned') {
        throw forbidden('账号已被封禁，无法开通媒体服务')
      }
      await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "userId" = ${userId} FOR UPDATE`
      const pass = await tx.mediaPass.findUniqueOrThrow({ where: { userId } })
      if (pass.provisioningState !== 'awaiting_username') {
        if (pass.embyUsername) {
          return {
            action: 'provisioning_started',
            embyUsername: pass.embyUsername,
            provisioningState: pass.provisioningState,
          }
        }
        throw conflict('账号当前已在开通处理中，请勿重复提交')
      }
      await lockNormalizedEmbyUsernameInTx(tx, desiredUsername)
      if (await isUsernameTakenInPg(tx, desiredUsername, userId)) {
        if (autoGenerated) {
          throw new Prisma.PrismaClientKnownRequestError('Auto username collision', {
            code: 'P2002',
            clientVersion: '6.19.3',
          })
        }
        throw conflict('该 Emby 用户名已被占用，请换一个')
      }

      const nextProvGen = pass.provisioningGeneration + 1
      // Separate immutable gift claim key (`tg_bind_gift:u<uid>`) from versioned per-selection
      // provisioning operationKey (`tg_bind_gift:u<uid>:g<gen>`) so repicking after USERNAME_TAKEN
      // never hits media-core's `409 OPERATION_CONFLICT` digest check!
      const operationKey = `tg_bind_gift:u${userId}:g${nextProvGen}`

      const updatedPass = await tx.mediaPass.update({
        where: { id: pass.id },
        data: {
          embyUsername: desiredUsername,
          provisioningGeneration: nextProvGen,
          provisioningState: 'provisioning',
          provisioningStartedAt: now,
          provisioningErrorCode: null,
          delayNotifiedAt: null,
          adminAlertedAt: null,
          terminalAlertedAt: null,
        },
      })

      await recalculateAndEnqueuePolicyInTx(
        tx,
        updatedPass,
        'tg_bind_gift',
        now,
        undefined,
        undefined,
        {
          eventType: 'provision_and_sync',
          extraPayload: {
            operationKey,
            sku: TG_BIND_GIFT_SKU,
            desiredEmbyUsername: desiredUsername,
            autoGenerated,
            provisioningGeneration: nextProvGen,
          },
        },
      )

      return {
        action: 'provisioning_started',
        embyUsername: desiredUsername,
        provisioningState: 'provisioning',
      }
    })
  } catch (err) {
    if (!autoGenerated && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw conflict('该 Emby 用户名已被占用，请换一个')
    }
    throw err
  }
}

/**
 * Atomically replace an auto-generated username AND update the lease-fenced outbox payload
 * in ONE PostgreSQL transaction (strict canonical lock order: governance -> MediaPass -> Outbox)
 * if media-core reports `USERNAME_TAKEN` during background provisioning.
 */
export async function rotateAutoUsernameAndOutboxAtomically(input: {
  outboxId: number
  leaseToken: string
  passId: number
  userId: number
  basePayload: Record<string, unknown>
}): Promise<{ rotated: true; username: string; operationKey: string } | { rotated: false; reason: 'stale_lease' | 'exhausted' }> {
  const { outboxId, leaseToken, passId, userId, basePayload } = input
  for (let attempt = 0; attempt < MAX_AUTO_USERNAME_ATTEMPTS; attempt += 1) {
    const candidate = generateAutoEmbyUsername()
    try {
      const outcome = await prisma.$transaction(async tx => {
        await lockUserGovernanceInTx(tx, userId)
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${passId} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: passId } })
        if (!pass || pass.userId !== userId || pass.provisioningState === 'ready') {
          return { kind: 'stale' as const }
        }
        await lockNormalizedEmbyUsernameInTx(tx, candidate)
        if (await isUsernameTakenInPg(tx, candidate, userId)) {
          return { kind: 'retry' as const }
        }
        const nextProvGen = pass.provisioningGeneration + 1
        const nextOpKey = `tg_bind_gift:u${userId}:g${nextProvGen}`
        const outboxUpd = await tx.mediaEntitlementOutbox.updateMany({
          where: { id: outboxId, leaseToken },
          data: {
            status: 'pending',
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: new Date(),
            lastError: 'AUTO_USERNAME_ROTATED',
            payload: {
              ...basePayload,
              operationKey: nextOpKey,
              desiredEmbyUsername: candidate,
              provisioningGeneration: nextProvGen,
            } as Prisma.InputJsonValue,
          },
        })
        if (outboxUpd.count !== 1) {
          return { kind: 'stale' as const }
        }
        await tx.mediaPass.update({
          where: { id: passId },
          data: {
            embyUsername: candidate,
            provisioningGeneration: nextProvGen,
          },
        })
        return { kind: 'ok' as const, username: candidate, operationKey: nextOpKey }
      })
      if (outcome.kind === 'ok') {
        return { rotated: true, username: outcome.username, operationKey: outcome.operationKey }
      }
      if (outcome.kind === 'stale') {
        return { rotated: false, reason: 'stale_lease' }
      }
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        continue
      }
      throw err
    }
  }
  return { rotated: false, reason: 'exhausted' }
}
