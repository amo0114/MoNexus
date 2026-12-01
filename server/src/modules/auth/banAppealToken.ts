import { prisma } from '../../lib/prisma.js'
import { effectiveBanWhere } from '../accountGovernance/status.js'
import { generateAuthToken, hashAuthToken } from './credentialPrimitives.js'

const BAN_APPEAL_TOKEN_TTL_MS = 30 * 60 * 1000

/** The newest effective structured ban; legacy status-only bans have none and cannot be appealed. */
export function currentEffectiveBan(userId: number, db: Pick<typeof prisma, 'accountBan'> = prisma) {
  return db.accountBan.findFirst({
    where: { userId, ...effectiveBanWhere() },
    orderBy: [{ startsAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
  })
}

/**
 * Issued only after the password was proven. Replaces every earlier token so at
 * most one is usable; returns null when there is no structured ban to appeal.
 */
export async function issueBanAppealToken(userId: number) {
  return prisma.$transaction(async (tx) => {
    // Concurrent logins must not both leave a live token behind.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ban-appeal-token:${userId}`}, 0))`
    const ban = await currentEffectiveBan(userId, tx)
    if (!ban) return null
    const now = new Date()
    await tx.banAppealToken.updateMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    })
    const token = generateAuthToken()
    const expiresAt = new Date(now.getTime() + BAN_APPEAL_TOKEN_TTL_MS)
    await tx.banAppealToken.create({ data: { userId, accountBanId: ban.id, tokenHash: hashAuthToken(token), expiresAt } })
    return { token, expiresAt }
  })
}

export async function findLiveBanAppealToken(token: string) {
  return prisma.banAppealToken.findFirst({
    where: { tokenHash: hashAuthToken(token), revokedAt: null, expiresAt: { gt: new Date() } },
    select: { userId: true, accountBanId: true },
  })
}

/** The ban the token was issued for, only while it is still in force. */
export function effectiveBanById(userId: number, banId: string) {
  return prisma.accountBan.findFirst({ where: { id: banId, userId, ...effectiveBanWhere() }, select: { id: true } })
}
