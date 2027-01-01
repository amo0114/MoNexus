import {
  clearPresenceForRevokedSessions,
  syncPresenceAfterShopGovernanceChange,
} from '../../lib/csPresenceSync.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import {
  runAccountGovernancePostCommitHooks,
  runAccountGovernanceTxHooks,
} from '../../lib/accountGovernanceHooks.js'
import { badRequest, notFound } from '../../lib/httpError.js'
import { invalidate } from '../../lib/userStatusCache.js'
import {
  lockUserRefreshSessionMutations,
  revokeAllUserRefreshTokensInTx,
  type SessionRequestMetadata,
} from '../auth/sessionService.js'
import { commandInTx, governanceConflict, writeGovernanceAudit } from '../governance/common.js'
import { assertPermission } from '../adminAuthorization/service.js'
import { effectiveBanWhere } from './status.js'

export function serializeBan<T extends { expiresAt: Date | null; releasedAt: Date | null }>(
  ban: T,
) {
  return {
    ...ban,
    effective: !ban.releasedAt && (!ban.expiresAt || ban.expiresAt.getTime() > Date.now()),
  }
}
export async function createBan(
  actor: number,
  userId: number,
  key: string,
  input: { reasonCode: string; reason: string; expiresAt: string | null },
  metadata?: SessionRequestMetadata,
) {
  let postCommit: {
    revokedSessionIds: string[]
    affectedShops: Array<{ merchantId: number; alreadyNotifiedMerchantUserIds: number[]; trigger: string }>
  } | null = null

  const result = await prisma.$transaction(async (tx) => {
    postCommit = null
    await assertPermission(actor, 'users.ban', tx)
    await lockUserRefreshSessionMutations(tx, userId)
    return commandInTx(tx, actor, 'account.ban', key, { userId, ...input }, async () => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { role: true } })
      if (!user) throw notFound('用户不存在')
      if (userId === actor || user.role === 'admin') throw badRequest('不能封禁自己或管理员账号')
      const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null
      if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()))
        throw badRequest('封禁到期时间必须晚于现在')
      if (await tx.accountBan.findFirst({ where: { userId, ...effectiveBanWhere() } }))
        throw governanceConflict('STATE_CONFLICT', '用户已经处于封禁状态')
      await tx.accountBan.updateMany({
        where: { userId, releasedAt: null, expiresAt: { lte: new Date() } },
        data: { releasedAt: new Date(), releaseReason: 'expired', version: { increment: 1 } },
      })
      const ban = await tx.accountBan.create({
        data: {
          userId,
          reasonCode: input.reasonCode,
          reason: input.reason,
          startsAt: new Date(),
          expiresAt,
          createdByUserId: actor,
        },
      })
      await tx.user.update({ where: { id: userId }, data: { status: 'banned' } })
      await runAccountGovernanceTxHooks(tx, userId, 'account_banned')
      const revoked = await revokeAllUserRefreshTokensInTx(userId, tx, 'revoke_all', metadata)
      await writeGovernanceAudit(tx, actor, 'account.ban.created', 'user', userId, {
        reasonCode: input.reasonCode,
        reason: input.reason,
      })
      // E5: proactively trigger re-auth for banned buyer/owner and all active staff of a banned owner's shop.
      await emitCsSyncInTx(tx, userId, 'buyer', 'account_banned')
      const [ownedShop, activeStaffMembership] = await Promise.all([
        tx.merchant.findUnique({ where: { userId }, select: { id: true } }),
        tx.merchantStaff.findFirst({ where: { userId, status: 'active' }, select: { merchantId: true } }),
      ])
      const merchantRecipients: number[] = []
      const affectedShops: Array<{
        merchantId: number
        alreadyNotifiedMerchantUserIds: number[]
        trigger: string
      }> = []
      if (ownedShop) {
        const staff = await tx.merchantStaff.findMany({
          where: { merchantId: ownedShop.id, status: 'active' },
          select: { userId: true },
        })
        const ownerShopRecipients = [userId, ...staff.map((s) => s.userId)]
        merchantRecipients.push(...ownerShopRecipients)
        affectedShops.push({
          merchantId: ownedShop.id,
          alreadyNotifiedMerchantUserIds: ownerShopRecipients,
          trigger: 'owner_banned',
        })
      }
      if (activeStaffMembership) {
        merchantRecipients.push(userId)
        if (!ownedShop || activeStaffMembership.merchantId !== ownedShop.id) {
          affectedShops.push({
            merchantId: activeStaffMembership.merchantId,
            // P1 only notified the banned staff member; remaining shop members MUST still receive presence sync.
            alreadyNotifiedMerchantUserIds: [userId],
            trigger: 'account_banned',
          })
        }
      }
      if (merchantRecipients.length > 0) {
        await emitCsSyncInTx(tx, merchantRecipients, 'merchant', ownedShop ? 'owner_banned' : 'account_banned')
      }
      postCommit = {
        revokedSessionIds: [...revoked.revokedSessionIds, 'legacy'],
        affectedShops,
      }
      return serializeBan(ban)
    })
  })
  invalidate(userId)
  await runAccountGovernancePostCommitHooks(userId, 'account_banned')
  if (postCommit) {
    const info = postCommit as {
      revokedSessionIds: string[]
      affectedShops: Array<{ merchantId: number; alreadyNotifiedMerchantUserIds: number[]; trigger: string }>
    }
    const affectedIds = info.affectedShops.map((s) => s.merchantId)
    const forceFullByMerchant = new Map(
      info.affectedShops.map((s) => [s.merchantId, s.alreadyNotifiedMerchantUserIds.length === 0]),
    )
    const clearOutcomes = await clearPresenceForRevokedSessions(userId, info.revokedSessionIds, {
      trigger: 'account_banned',
      extraAffectedMerchantIds: affectedIds,
      skipReconcileMerchantIds: affectedIds,
      forceFullByMerchant,
    })
    for (const shop of info.affectedShops) {
      const cleared = clearOutcomes.get(shop.merchantId)
      await syncPresenceAfterShopGovernanceChange({
        merchantId: shop.merchantId,
        trigger: shop.trigger,
        alreadyNotifiedMerchantUserIds: shop.alreadyNotifiedMerchantUserIds,
        ...(cleared?.transitioned && cleared.originSeq > 0 ? { existingOriginSeq: cleared.originSeq } : {}),
      })
    }
  }
  return result
}
export async function releaseBan(
  actor: number,
  userId: number,
  banId: string,
  key: string,
  input: { expectedVersion: number; reason: string },
  metadata?: SessionRequestMetadata,
) {
  let postCommit: {
    revokedSessionIds: string[]
    affectedMerchantIds: number[]
  } | null = null

  const result = await prisma.$transaction(async (tx) => {
    postCommit = null
    await assertPermission(actor, 'users.ban', tx)
    await lockUserRefreshSessionMutations(tx, userId)
    return commandInTx(
      tx,
      actor,
      'account.ban.release',
      key,
      { userId, banId, ...input },
      async () => {
        const ban = await tx.accountBan.findFirst({ where: { id: banId, userId } })
        if (!ban) throw notFound('封禁记录不存在')
        if (ban.version !== input.expectedVersion || ban.releasedAt)
          throw governanceConflict('STATE_CONFLICT', '封禁记录已变化')
        const updated = await tx.accountBan.update({
          where: { id: banId, version: input.expectedVersion, releasedAt: null },
          data: {
            releasedAt: new Date(),
            releasedByUserId: actor,
            releaseReason: input.reason,
            version: { increment: 1 },
          },
        })
        await tx.user.update({ where: { id: userId }, data: { status: 'active' } })
        await runAccountGovernanceTxHooks(tx, userId, 'ban_released')
        const revoked = await revokeAllUserRefreshTokensInTx(userId, tx, 'revoke_all', metadata)
        await writeGovernanceAudit(tx, actor, 'account.ban.released', 'user', userId, {
          reason: input.reason,
        })
        const [ownedShop, activeStaffMembership] = await Promise.all([
          tx.merchant.findUnique({ where: { userId }, select: { id: true } }),
          tx.merchantStaff.findFirst({ where: { userId, status: 'active' }, select: { merchantId: true } }),
        ])
        const affectedMerchantIds = [
          ...new Set([
            ...(ownedShop ? [ownedShop.id] : []),
            ...(activeStaffMembership ? [activeStaffMembership.merchantId] : []),
          ]),
        ]
        postCommit = {
          revokedSessionIds: revoked.revokedSessionIds,
          affectedMerchantIds,
        }
        return serializeBan(updated)
      },
    )
  })
  invalidate(userId)
  await runAccountGovernancePostCommitHooks(userId, 'ban_released')
  if (postCommit) {
    const info = postCommit as { revokedSessionIds: string[]; affectedMerchantIds: number[] }
    const clearOutcomes =
      info.revokedSessionIds.length > 0
        ? await clearPresenceForRevokedSessions(userId, info.revokedSessionIds, {
            trigger: 'ban_released',
            extraAffectedMerchantIds: info.affectedMerchantIds,
            skipReconcileMerchantIds: info.affectedMerchantIds,
          })
        : new Map<number, { transitioned: boolean; originSeq: number }>()
    for (const merchantId of info.affectedMerchantIds) {
      const cleared = clearOutcomes.get(merchantId)
      await syncPresenceAfterShopGovernanceChange({
        merchantId,
        trigger: 'ban_released',
        ...(cleared?.transitioned && cleared.originSeq > 0 ? { existingOriginSeq: cleared.originSeq } : {}),
      })
    }
  }
  return result
}

/** Projection housekeeping only; accountStatus already makes expiry effective without this worker. */
export async function releaseExpiredBans() {
  const candidates = await prisma.accountBan.findMany({
    where: { releasedAt: null, expiresAt: { lte: new Date() } },
    select: { userId: true, id: true },
    take: 100,
  })
  for (const item of candidates) {
    const affectedMerchantIds = await prisma.$transaction(async (tx) => {
      await lockUserRefreshSessionMutations(tx, item.userId)
      const closed = await tx.accountBan.updateMany({
        where: { id: item.id, releasedAt: null, expiresAt: { lte: new Date() } },
        data: { releasedAt: new Date(), releaseReason: 'expired', version: { increment: 1 } },
      })
      if (
        closed.count &&
        !(await tx.accountBan.findFirst({ where: { userId: item.userId, ...effectiveBanWhere() } }))
      ) {
        await tx.user.update({ where: { id: item.userId }, data: { status: 'active' } })
        await runAccountGovernanceTxHooks(tx, item.userId, 'ban_expired')
        const [ownedShop, activeStaffMembership] = await Promise.all([
          tx.merchant.findUnique({ where: { userId: item.userId }, select: { id: true } }),
          tx.merchantStaff.findFirst({ where: { userId: item.userId, status: 'active' }, select: { merchantId: true } }),
        ])
        return [
          ...new Set([
            ...(ownedShop ? [ownedShop.id] : []),
            ...(activeStaffMembership ? [activeStaffMembership.merchantId] : []),
          ]),
        ]
      }
      return [] as number[]
    })
    invalidate(item.userId)
    await runAccountGovernancePostCommitHooks(item.userId, 'ban_expired')
    for (const merchantId of affectedMerchantIds) {
      await syncPresenceAfterShopGovernanceChange({
        merchantId,
        trigger: 'ban_expired',
      })
    }
  }
  return candidates.length
}
