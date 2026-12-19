import type { Prisma } from '@prisma/client'
import { emitCsSyncInTx } from './realtimeCsSync.js'

type SyncTx = Prisma.TransactionClient

export type SupportTicketCsSyncTarget = {
  channel: string
  requesterUserId: number
  merchantId: number | null
  assigneeUserId: number | null
  escalatedAt: Date | null
}

/**
 * Pure-DB live ban check (mirrors accountGovernance/status.ts without importing
 * any domain module, keeping `lib/*` and leaf `orderConversations` strictly acyclic).
 */
async function isUserBannedInTx(tx: SyncTx, userId: number, now: Date): Promise<boolean> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: {
      status: true,
      accountBans: { where: { releasedAt: null }, select: { expiresAt: true } },
    },
  })
  if (!user) return true
  if (user.accountBans.some((b) => b.expiresAt === null || b.expiresAt.getTime() > now.getTime())) {
    return true
  }
  if (user.status === 'active' || user.status === '正常') return false
  if (!['banned', '已封禁'].includes(user.status)) return true
  if (user.accountBans.length > 0) return false
  const historical = await tx.accountBan.count({ where: { userId } })
  return historical === 0
}

/** Mirrors merchantCapabilities(status, ownerBanned, ownerRole).includes('history.read'). */
function hasMerchantHistoryRead(status: string | null, ownerBanned: boolean, ownerRole: string | null): boolean {
  if (ownerBanned || ownerRole === 'admin' || !status) return false
  return true
}

/**
 * Emit zero-body `cs.sync` frames to all currently eligible parties of a SupportTicket
 * inside the same transaction (design.md §3.8, E1/E5):
 * - buyer/requester (`scope='buyer'`) if unbanned
 * - eligible merchant owner & active staff (`scope='merchant'`) on `channel='merchant'`
 *   when shop retains `history.read`, excluding `requesterUserId` & banned accounts
 * - active support admins (`scope='admin'`, bounded cap 50) on `channel='platform'` or
 *   `escalatedAt != null`; `assigneeUserId` is NEVER added to admin recipients on a
 *   merchant ticket (where `assigneeUserId` is a shop member) and on platform tickets
 *   still requires live `role='admin'` + `super` or `support.read`/`support.handle`.
 */
export async function emitSupportTicketCsSyncInTx(
  tx: SyncTx,
  ticket: SupportTicketCsSyncTarget,
  trigger: string,
): Promise<void> {
  const now = new Date()

  if (!(await isUserBannedInTx(tx, ticket.requesterUserId, now))) {
    await emitCsSyncInTx(tx, ticket.requesterUserId, 'buyer', trigger)
  }

  if (ticket.channel === 'merchant' && ticket.merchantId != null) {
    const merchant = await tx.merchant.findUnique({
      where: { id: ticket.merchantId },
      select: { id: true, userId: true, status: true, user: { select: { role: true } } },
    })
    if (merchant) {
      const ownerBanned = await isUserBannedInTx(tx, merchant.userId, now)
      if (hasMerchantHistoryRead(merchant.status, ownerBanned, merchant.user.role)) {
        const staff = await tx.merchantStaff.findMany({
          where: { merchantId: merchant.id, status: 'active' },
          select: { userId: true },
        })
        const eligible: number[] = []
        for (const uid of new Set([merchant.userId, ...staff.map((s) => s.userId)])) {
          if (uid === ticket.requesterUserId) continue
          if (await isUserBannedInTx(tx, uid, now)) continue
          eligible.push(uid)
        }
        if (eligible.length > 0) {
          await emitCsSyncInTx(tx, eligible, 'merchant', trigger)
        }
      }
    }
  }

  if (ticket.channel === 'platform' || ticket.escalatedAt != null) {
    const activeAdminIds: number[] = []
    const seenAdminIds = new Set<number>()

    // P2-R2-01: prioritize the verified platform ticket assignee FIRST so they are
    // never truncated when >= 50 active support admins exist.
    if (ticket.channel === 'platform' && ticket.assigneeUserId != null) {
      const assigneeAuth = await tx.adminAuthorization.findFirst({
        where: {
          userId: ticket.assigneeUserId,
          user: { role: 'admin' },
          OR: [
            { tier: 'super' },
            {
              user: {
                permissionGrants: {
                  some: { revokedAt: null, permissionCode: { in: ['support.read', 'support.handle'] } },
                },
              },
            },
          ],
        },
        select: { userId: true },
      })
      if (assigneeAuth && !(await isUserBannedInTx(tx, assigneeAuth.userId, now))) {
        seenAdminIds.add(assigneeAuth.userId)
        activeAdminIds.push(assigneeAuth.userId)
      }
    }

    const adminRows = await tx.adminAuthorization.findMany({
      where: {
        user: { role: 'admin' },
        OR: [
          { tier: 'super' },
          {
            user: {
              permissionGrants: {
                some: { revokedAt: null, permissionCode: { in: ['support.read', 'support.handle'] } },
              },
            },
          },
        ],
      },
      select: { userId: true },
      orderBy: { userId: 'asc' },
      take: 50,
    })
    for (const row of adminRows) {
      if (activeAdminIds.length >= 50) break
      if (seenAdminIds.has(row.userId)) continue
      if (!(await isUserBannedInTx(tx, row.userId, now))) {
        seenAdminIds.add(row.userId)
        activeAdminIds.push(row.userId)
      }
    }
    if (activeAdminIds.length > 0) {
      await emitCsSyncInTx(tx, activeAdminIds, 'admin', trigger)
    }
  }
}
