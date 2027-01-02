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
import { DAY_MS } from './skuPolicy.js'

export const TG_BIND_GIFT_SKU = 'media_pass_30d'
export const TG_BIND_GIFT_DURATION_DAYS = 30

const TG_ID_RE = /^[1-9][0-9]{4,19}$/
const XBOARD_PROBE_BUDGET_MS = 3_000
const MAX_AUTO_USERNAME_ATTEMPTS = 12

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
        | 'already_claimed'
        | 'already_has_pass'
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
        select: { id: true },
      })
      if (claimed) {
        if (eligibilityFence) {
          await tx.mediaGiftEligibilityCheck.updateMany({
            where: {
              id: eligibilityFence.checkId,
              generation: eligibilityFence.generation,
              leaseToken: eligibilityFence.leaseToken,
            },
            data: {
              status: 'skipped_claimed',
              leaseToken: null,
              leaseUntil: null,
              checkedAt: now,
              lastError: null,
            },
          })
        }
        return { granted: false, reason: 'already_claimed' }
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
        await tx.mediaGiftEligibilityCheck.updateMany({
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
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { granted: false, reason: 'already_claimed' }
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

async function isUsernameTakenInPg(
  tx: Prisma.TransactionClient,
  username: string,
  excludeUserId?: number,
): Promise<boolean> {
  const rows = excludeUserId
    ? await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "MediaPass"
        WHERE LOWER("embyUsername") = LOWER(${username})
          AND "userId" <> ${excludeUserId}
        LIMIT 1
      `
    : await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "MediaPass"
        WHERE LOWER("embyUsername") = LOWER(${username})
        LIMIT 1
      `
  return rows.length > 0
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
  now?: Date
}): Promise<{
  action: 'provisioning_started' | 'renamed' | 'unchanged'
  embyUsername: string
  provisioningState: string
}> {
  if (!config.mediaPass.enabled) {
    throw badRequest('媒体服务暂未启用')
  }
  const { userId, mode } = input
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

  // Case 2: Already provisioned (`ready`) -> live rename!
  if (passSnapshot.provisioningState === 'ready') {
    if (mode !== 'custom') {
      throw badRequest('账号已开通，修改用户名请直接输入新的自定义名称')
    }
    const validated = validateCustomEmbyUsername(input.username)
    if (!validated.ok) throw badRequest(validated.message)
    const desired = validated.username

    if (passSnapshot.embyUsername && passSnapshot.embyUsername.toLowerCase() === desired.toLowerCase()) {
      return {
        action: 'unchanged',
        embyUsername: passSnapshot.embyUsername,
        provisioningState: 'ready',
      }
    }

    // Phase 1: Atomically reserve the new username in PostgreSQL (case-insensitive UNIQUE enforced)
    const previousUsername = await prisma.$transaction(async tx => {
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
      if (await isUsernameTakenInPg(tx, desired, userId)) {
        throw conflict('该 Emby 用户名已被其他用户占用，请换一个')
      }
      try {
        await tx.mediaPass.update({
          where: { id: locked.id },
          data: { embyUsername: desired },
        })
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw conflict('该 Emby 用户名已被其他用户占用，请换一个')
        }
        throw err
      }
      return locked.embyUsername
    })

    // Phase 2: Apply rename in Emby via media-core; roll back PG reservation on failure!
    try {
      const reply = await callMediaCore<{ ok?: boolean; embyUsername?: string; code?: string }>(
        '/internal/principal/rename',
        {
          serviceNamespace: passSnapshot.serviceNamespace,
          userId,
          newUsername: desired,
        },
      )
      if (reply.ok !== true) {
        throw new MediaCoreTransportError(reply.code ?? 'RENAME_FAILED', '修改 Emby 用户名失败')
      }
      return {
        action: 'renamed',
        embyUsername: typeof reply.embyUsername === 'string' && reply.embyUsername ? reply.embyUsername : desired,
        provisioningState: 'ready',
      }
    } catch (err) {
      await prisma.mediaPass
        .updateMany({
          where: { userId, embyUsername: desired },
          data: { embyUsername: previousUsername },
        })
        .catch(() => {})
      if (err instanceof MediaCoreTransportError) {
        if (err.code === 'USERNAME_TAKEN') {
          throw conflict('该 Emby 用户名已被占用，请换一个')
        }
        if (err.code === 'PROTECTED_PRINCIPAL') {
          throw forbidden('该受保护账号不支持通过机器人自助改名')
        }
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
      if (await isUsernameTakenInPg(tx, desiredUsername, userId)) {
        if (autoGenerated) {
          throw new Prisma.PrismaClientKnownRequestError('Auto username collision', {
            code: 'P2002',
            clientVersion: '6.19.3',
          })
        }
        throw conflict('该 Emby 用户名已被占用，请换一个')
      }

      const claim = await tx.mediaTgBindGiftClaim.findUnique({
        where: { userId },
        select: { operationKey: true },
      })
      const operationKey = claim?.operationKey ?? `tg_bind_gift:u${userId}`

      const updatedPass = await tx.mediaPass.update({
        where: { id: pass.id },
        data: {
          embyUsername: desiredUsername,
          provisioningState: 'provisioning',
          provisioningStartedAt: now,
          provisioningErrorCode: null,
          delayNotifiedAt: null,
          adminAlertedAt: null,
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
 * Replace an auto-generated username if media-core reports `USERNAME_TAKEN` during
 * background provisioning, updating PG atomically before retrying.
 */
export async function rotateAutoUsernameOnCollision(passId: number, userId: number): Promise<string | null> {
  for (let attempt = 0; attempt < MAX_AUTO_USERNAME_ATTEMPTS; attempt += 1) {
    const candidate = generateAutoEmbyUsername()
    try {
      const updated = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${passId} FOR UPDATE`
        const pass = await tx.mediaPass.findUnique({ where: { id: passId } })
        if (!pass || pass.userId !== userId || pass.provisioningState === 'ready') return null
        if (await isUsernameTakenInPg(tx, candidate, userId)) return ''
        await tx.mediaPass.update({
          where: { id: passId },
          data: { embyUsername: candidate },
        })
        return candidate
      })
      if (updated === null) return null
      if (updated) return updated
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        continue
      }
      throw err
    }
  }
  return null
}
