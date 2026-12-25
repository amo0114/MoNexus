import { createHash, randomBytes } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { Prisma, type SupportTicket } from '@prisma/client'
import { lockPreSalesConversationForUpdate, readDbClockTimestamp } from '../../lib/csLocks.js'
import { conflict, forbidden, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { supersedeActiveTasksBatchInTx, type CsTaskChannel } from '../customerServiceTasks/index.js'
import { isOperatingMerchant, merchantCapabilities } from '../merchantGovernance/accessPolicy.js'
import { lockUserRefreshSessionMutations } from '../auth/sessionService.js'
import { NotificationDispatcher, type SupportNotificationType } from '../notifications/dispatcher.js'
import {
  appendEvent,
  emitSupportTicketCsSyncInTx,
  lockTicket,
  notifySupport,
  touchInternalData,
  type Tx,
} from './core.js'
import { MAX_MERCHANT_STAFF, STAFF_INVITE_TTL_MS } from './schema.js'

export type MerchantMember = {
  userId: number
  merchantId: number
  merchantName: string
  ownerUserId: number
  memberRole: 'owner' | 'staff'
  canRead: boolean
  canWrite: boolean
  canInviteStaff: boolean
}

/**
 * Owner or active staff, re-read on every request: removal and shop status
 * changes take effect immediately, nothing is cached in the JWT.
 */
export async function resolveMerchantMember(userId: number): Promise<MerchantMember | null> {
  const shopSelect = {
    id: true, name: true, status: true, userId: true, user: { select: { role: true } },
  } satisfies Prisma.MerchantSelect
  const owned = await prisma.merchant.findUnique({ where: { userId }, select: shopSelect })
  // Existing pending/rejected application rows are not operating shops.
  // Do not let the application shadow a historical active staff relationship.
  const staff = owned?.status === 'active' || owned?.status === 'suspended' ? null
    : await prisma.merchantStaff.findFirst({
      where: { userId, status: 'active' },
      select: { merchant: { select: shopSelect } },
    })
  const merchant = staff?.merchant ?? owned
  if (!merchant) return null
  // The owner's ban suspends every member, as it does the owner's own shop.
  const banned = await isAccountBanned(merchant.userId)
  const capabilities = merchantCapabilities(merchant.status, banned, merchant.user.role)
  return {
    userId,
    merchantId: merchant.id,
    merchantName: merchant.name,
    ownerUserId: merchant.userId,
    memberRole: staff ? 'staff' : 'owner',
    canRead: capabilities.includes('history.read'),
    canWrite: capabilities.includes('orders.existing.write'),
    canInviteStaff: !staff && capabilities.includes('operations.read'),
  }
}

/** `any`: membership alone, so staff can always leave a shop whatever its state. */
export function requireMerchantMember(access: 'any' | 'read' | 'write' | 'owner') {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const member = await resolveMerchantMember(req.user!.userId)
      if (!member) throw forbidden('你不是任何店铺的成员')
      if (access !== 'any' && !member.canRead) throw forbidden('店铺当前不可处理订单会话')
      if ((access === 'write' || access === 'owner') && !member.canWrite) throw forbidden('店铺当前不可处理订单会话')
      if (access === 'owner' && member.memberRole !== 'owner') throw forbidden('只有店主可以管理客服')
      res.locals.merchantMember = member
      next()
    } catch (err) {
      next(err)
    }
  }
}

export const memberOf = (res: Response) => res.locals.merchantMember as MerchantMember

/**
 * Re-verify active shop membership, live ban status (member & owner), and
 * `orders.existing.write` capability INSIDE an already-locked transaction
 * (after holding Slot 3 account governance + Slot 3.5 merchant-staff SH + Slot 4 Merchant SH).
 * Eliminates the P0-01 race between `revokeStaff` and in-flight merchant writes.
 */
export async function assertActiveMerchantMemberWriteInTx(tx: Tx, member: MerchantMember): Promise<void> {
  const merchant = await tx.merchant.findUnique({
    where: { id: member.merchantId },
    select: { id: true, userId: true, status: true, user: { select: { role: true } } },
  })
  if (!merchant) throw forbidden('店铺不存在或不可操作')
  if (member.memberRole === 'owner') {
    if (merchant.userId !== member.userId) throw forbidden('你不再是该店铺的店主')
  } else {
    const activeStaff = await tx.merchantStaff.findFirst({
      where: { merchantId: member.merchantId, userId: member.userId, status: 'active' },
      select: { id: true },
    })
    if (!activeStaff) throw forbidden('你已不再是该店铺的在职客服')
  }
  if (await isAccountBanned(member.userId, tx)) throw forbidden('账号已被封禁')
  const ownerBanned = merchant.userId === member.userId ? false : await isAccountBanned(merchant.userId, tx)
  const capabilities = merchantCapabilities(merchant.status, ownerBanned, merchant.user.role)
  if (!capabilities.includes('orders.existing.write')) {
    throw forbidden('店铺当前不可处理客服会话')
  }
}

/**
 * Re-verify active shop membership, live ban status (member & owner), and
 * `history.read` capability INSIDE an already-locked transaction (Slot 3 ->
 * Slot 3.5 -> Slot 4 shared locks). Serializes merchant `/read` receipt
 * advancement against concurrent `removeStaff` / `leaveShop` / `createBan`.
 */
export async function assertActiveMerchantMemberReadInTx(tx: Tx, member: MerchantMember): Promise<void> {
  const merchant = await tx.merchant.findUnique({
    where: { id: member.merchantId },
    select: { id: true, userId: true, status: true, user: { select: { role: true } } },
  })
  if (!merchant) throw forbidden('店铺不存在或不可操作')
  if (member.memberRole === 'owner') {
    if (merchant.userId !== member.userId) throw forbidden('你不再是该店铺的店主')
  } else {
    const activeStaff = await tx.merchantStaff.findFirst({
      where: { merchantId: member.merchantId, userId: member.userId, status: 'active' },
      select: { id: true },
    })
    if (!activeStaff) throw forbidden('你已不再是该店铺的在职客服')
  }
  if (await isAccountBanned(member.userId, tx)) throw forbidden('账号已被封禁')
  const ownerBanned = merchant.userId === member.userId ? false : await isAccountBanned(merchant.userId, tx)
  const capabilities = merchantCapabilities(merchant.status, ownerBanned, merchant.user.role)
  if (!capabilities.includes('history.read')) {
    throw forbidden('店铺当前不可访问客服会话')
  }
}

/**
 * Re-verify live membership and read capability before reading post-commit details,
 * preventing a staff member revoked concurrently from reading details via stale `member`.
 */
export async function requireFreshMerchantMemberRead(member: MerchantMember): Promise<MerchantMember> {
  if (await isAccountBanned(member.userId)) {
    throw forbidden('账号已被封禁')
  }
  const fresh = await resolveMerchantMember(member.userId)
  if (!fresh || fresh.merchantId !== member.merchantId || !fresh.canRead) {
    throw forbidden('你已失去该店铺客服访问权限')
  }
  return fresh
}

/** Owner plus active staff: the merchant side of every conversation of this shop. */
export async function merchantMemberIds(db: Tx | typeof prisma, merchantId: number) {
  const merchant = await db.merchant.findUniqueOrThrow({ where: { id: merchantId }, select: { userId: true } })
  const staff = await db.merchantStaff.findMany({ where: { merchantId, status: 'active' }, select: { userId: true } })
  return [merchant.userId, ...staff.map((s) => s.userId)]
}

/**
 * Merchant-side recipients: the assignee when there is one, otherwise the owner
 * and every active staff member. The actor never notifies themself.
 */
export async function notifyMerchantSide(
  tx: Tx,
  ticket: SupportTicket,
  type: SupportNotificationType,
  messageId: number,
  options: { actorUserId?: number | null; everyone?: boolean; owner?: boolean; preferClaimant?: boolean } = {},
) {
  const members = await merchantMemberIds(tx, ticket.merchantId!)
  // `preferClaimant`: buyer follow-up on a `human_active` ticket notifies the active claimant first (P2-01).
  // `owner`: the assignee plus the owner, who stays informed of platform involvement.
  const activeClaimant = options.preferClaimant
    && ticket.receptionStatus === 'human_active'
    && ticket.claimedByUserId
    && members.includes(ticket.claimedByUserId)
    ? ticket.claimedByUserId
    : null
  const recipients = options.everyone
    ? members
    : activeClaimant
      ? [activeClaimant]
      : options.owner
        ? [members[0], ticket.assigneeUserId]
        : ticket.assigneeUserId ? [ticket.assigneeUserId] : members
  for (const userId of new Set(recipients)) {
    if (!userId || userId === options.actorUserId || userId === ticket.requesterUserId) continue
    await notifySupport(tx, ticket, type, { userId, role: 'merchant' }, messageId)
  }
}

// Serialize staffing capacity and membership mutations. Create/accept also use a
// shared Merchant row lock, compatible with existing orders' shared locks.
async function lockMerchantStaff(tx: Tx, merchantId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`merchant-staff:${merchantId}`}, 0))`
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** Governance locks this same row FOR UPDATE before changing the lifecycle. */
async function activeInvitingShop(tx: Tx, merchantId: number) {
  const [shop] = await tx.$queryRaw<Array<{ id: number; userId: number; name: string; status: string; role: string }>>`
    SELECT m."id", m."userId", m."name", m."status", u."role"
    FROM "Merchant" m JOIN "User" u ON u."id" = m."userId"
    WHERE m."id" = ${merchantId} FOR SHARE OF m`
  if (!shop || !isOperatingMerchant(shop.role, shop.status) || await isAccountBanned(shop.userId, tx)) return null
  return shop
}

export async function createInvite(member: MerchantMember) {
  return prisma.$transaction(async (tx) => {
    const shop = await activeInvitingShop(tx, member.merchantId)
    if (!shop || shop.userId !== member.userId) throw forbidden('店铺当前不能邀请客服，恢复营业后请重新发送')
    const token = randomBytes(32).toString('hex')
    const expiresAt = new Date(Date.now() + STAFF_INVITE_TTL_MS)
    const invite = await tx.merchantStaffInvite.create({
      data: { merchantId: shop.id, tokenHash: hashToken(token), createdByUserId: member.userId, expiresAt },
    })
    return { id: invite.id, token, expiresAt }
  })
}

export async function revokeInvite(member: MerchantMember, inviteId: number) {
  const revoked = await prisma.merchantStaffInvite.updateMany({
    where: { id: inviteId, merchantId: member.merchantId, usedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (revoked.count === 0) throw notFound('邀请不存在或已失效')
}

export async function listStaff(member: MerchantMember) {
  const now = new Date()
  const [staff, invites] = await Promise.all([
    prisma.merchantStaff.findMany({
      where: { merchantId: member.merchantId, status: 'active' },
      select: { id: true, createdAt: true, user: { select: { id: true, email: true, nickname: true } } },
      orderBy: { id: 'asc' },
    }),
    prisma.merchantStaffInvite.findMany({
      where: { merchantId: member.merchantId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true, createdAt: true, expiresAt: true },
      orderBy: { id: 'desc' },
    }),
  ])
  return { staff, invites, limit: MAX_MERCHANT_STAFF, canInviteStaff: member.canInviteStaff }
}

/** Members the conversation can be assigned to; staff only see nicknames of their colleagues. */
export async function assignableMembers(member: MerchantMember) {
  const ids = await merchantMemberIds(prisma, member.merchantId)
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, nickname: true, email: true } })
  return users.map((u) => ({
    id: u.id,
    nickname: u.nickname,
    email: member.memberRole === 'owner' ? u.email : null,
    role: u.id === member.ownerUserId ? 'owner' : 'staff',
  }))
}

export async function acceptInvite(userId: number, token: string) {
  try {
    return await prisma.$transaction(async (tx) => {
      // Same user lock as merchant application/approval; acquire it before any shop lock.
      await lockUserRefreshSessionMutations(tx, userId)
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { role: true, merchant: { select: { id: true } } },
      })
      if (user.role === 'admin') throw conflict('管理员不能成为商家客服')
      if (user.merchant) throw conflict('已拥有商家记录的账号不能成为其他店铺的客服')
      if (await isAccountBanned(userId, tx)) throw forbidden('账号已被封禁')
      const invite = await tx.merchantStaffInvite.findUnique({ where: { tokenHash: hashToken(token) }, select: { merchantId: true } })
      if (!invite) throw conflict('邀请链接无效或已失效')
      await lockMerchantStaff(tx, invite.merchantId)
      const merchant = await activeInvitingShop(tx, invite.merchantId)
      if (!merchant) throw conflict('邀请链接无效或已失效，请联系店主重新发送')
      // Atomic claim: an expired, revoked or already-used invite never matches.
      const claimed = await tx.$queryRaw<Array<{ id: number }>>`
        UPDATE "MerchantStaffInvite" SET "usedAt" = (clock_timestamp() AT TIME ZONE 'UTC'), "usedByUserId" = ${userId}
        WHERE "tokenHash" = ${hashToken(token)} AND "usedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
        RETURNING "id"`
      if (claimed.length === 0) throw conflict('邀请链接无效或已失效')
      if (await tx.merchantStaff.findFirst({ where: { userId, status: 'active' }, select: { id: true } }))
        throw conflict('你已经是某家店铺的客服，请先退出')
      const count = await tx.merchantStaff.count({ where: { merchantId: invite.merchantId, status: 'active' } })
      if (count >= MAX_MERCHANT_STAFF) throw conflict(`每家店铺最多 ${MAX_MERCHANT_STAFF} 名客服`)
      const invitedBy = await tx.merchantStaffInvite.findUniqueOrThrow({ where: { id: claimed[0].id }, select: { createdByUserId: true } })
      await tx.merchantStaff.create({ data: { merchantId: invite.merchantId, userId, invitedByUserId: invitedBy.createdByUserId } })
      return { merchantId: merchant.id, merchantName: merchant.name }
    })
  } catch (err) {
    // Two shops racing for the same user: the partial unique index decides.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict('你已经是某家店铺的客服，请先退出')
    throw err
  }
}

/** Removal and leaving take effect on the next request and release the member's open assignments & reception claims. */
async function revokeStaff(merchantId: number, where: Prisma.MerchantStaffWhereInput, actorUserId: number) {
  await prisma.$transaction(async (tx) => {
    await lockMerchantStaff(tx, merchantId)
    const row = await tx.merchantStaff.findFirst({ where: { ...where, merchantId, status: 'active' } })
    if (!row) throw notFound('客服不存在')
    const now = await readDbClockTimestamp(tx)
    await tx.merchantStaff.update({
      where: { id: row.id },
      data: { status: 'revoked', revokedAt: now, revokedByUserId: actorUserId },
    })

    const remainingMembers = await merchantMemberIds(tx, merchantId)
    const shop = await tx.merchant.findUnique({
      where: { id: merchantId },
      select: { userId: true, status: true, user: { select: { role: true } } },
    })
    const shopOwnerBanned = shop ? await isAccountBanned(shop.userId, tx) : true
    const shopCanRead = shop
      ? merchantCapabilities(shop.status, shopOwnerBanned, shop.user.role).includes('history.read')
      : false

    // M3a strictly monotonic batch lock order (design.md §3.3 & P1-02):
    //   Slot 3.5 EX (merchant-staff)
    //   -> Phase 1: pre-lock ALL candidate PreSalesConversations (Slot 5, id ASC EX)
    //   -> Phase 2: pre-lock ALL candidate SupportTickets (Slot 5, id ASC EX)
    //   -> Phase 3: re-verify locked rows & update conversation/ticket state
    //   -> Phase 4: single unified batch Slot 8 lock (id ASC EX) over union of affected tasks across both channels.
    const [claimedPreSalesCandidates, affectedTicketCandidates] = await Promise.all([
      tx.preSalesConversation.findMany({
        where: { merchantId, status: { not: 'closed' }, claimedByUserId: row.userId },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
      tx.supportTicket.findMany({
        where: {
          merchantId,
          channel: 'merchant',
          status: { not: 'closed' },
          OR: [{ claimedByUserId: row.userId }, { assigneeUserId: row.userId }],
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
    ])

    // Phase 1: pre-lock all candidate PreSalesConversation rows in id ASC order.
    for (const candidate of claimedPreSalesCandidates) {
      await lockPreSalesConversationForUpdate(tx, candidate.id)
    }

    // Phase 2: pre-lock all candidate SupportTicket rows in id ASC order.
    const lockedTickets: SupportTicket[] = []
    for (const candidate of affectedTicketCandidates) {
      lockedTickets.push(await lockTicket(tx, candidate.id))
    }

    // Phase 3: re-verify locked rows & mutate conversation/ticket state; collect Slot 8 task invalidation targets.
    const taskInvalidationTargets: Array<{ channel: CsTaskChannel; conversationId: number }> = []

    for (const candidate of claimedPreSalesCandidates) {
      const conv = await tx.preSalesConversation.findUnique({ where: { id: candidate.id } })
      if (!conv || conv.status === 'closed' || conv.claimedByUserId !== row.userId) continue
      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: {
          receptionStatus: 'waiting_human',
          claimedByUserId: null,
          claimedAt: null,
          claimExpiresAt: null,
          lastActivityAt: now,
          version: { increment: 1 },
        },
      })
      const event = await tx.preSalesMessage.create({
        data: {
          conversationId: conv.id,
          authorUserId: null,
          authorRole: 'system',
          senderType: 'system',
          kind: 'event',
          body: '原认领客服已离任，售前会话已自动释放回待人工队列',
          eventCode: 'staff_revoked_claim_released',
          createdAt: now,
        },
      })
      taskInvalidationTargets.push({ channel: 'pre_sales', conversationId: conv.id })
      for (const uid of new Set(remainingMembers)) {
        if (uid === row.userId || uid === conv.buyerUserId) continue
        if (await isAccountBanned(uid, tx)) continue
        await NotificationDispatcher.emitPreSales(
          {
            type: 'presales.claim_timeout_merchant',
            recipientUserId: uid,
            recipientRole: 'merchant',
            conversation: { id: conv.id, conversationNo: conv.conversationNo, merchantId: conv.merchantId },
            occurrenceId: event.id,
          },
          tx,
        )
      }
      if (!(await isAccountBanned(conv.buyerUserId, tx))) {
        await emitCsSyncInTx(tx, conv.buyerUserId, 'buyer', 'staff_revoked_claim_released')
      }
      if (shopCanRead) {
        const eligible: number[] = []
        for (const uid of new Set(remainingMembers)) {
          if (uid === conv.buyerUserId) continue
          if (!(await isAccountBanned(uid, tx))) eligible.push(uid)
        }
        if (eligible.length > 0) {
          await emitCsSyncInTx(tx, eligible, 'merchant', 'staff_revoked_claim_released')
        }
      }
    }

    for (const ticket of lockedTickets) {
      if (ticket.status === 'closed') continue
      const clearAssign = ticket.assigneeUserId === row.userId
      const clearClaim = ticket.claimedByUserId === row.userId
      if (!clearAssign && !clearClaim) continue

      if (clearClaim) {
        await tx.supportTicket.update({
          where: { id: ticket.id },
          data: {
            ...touchInternalData(now),
            receptionStatus: 'waiting_human',
            claimedByUserId: null,
            claimedAt: null,
            claimExpiresAt: null,
            ...(clearAssign ? { assigneeUserId: null } : {}),
          },
        })
        const event = await appendEvent(
          tx,
          ticket.id,
          'staff_revoked_claim_released',
          '原认领客服已离任，会话已自动释放回待人工队列',
          'merchant_internal',
          now,
        )
        taskInvalidationTargets.push({ channel: 'after_sales', conversationId: ticket.id })
        await notifyMerchantSide(
          tx,
          { ...ticket, assigneeUserId: clearAssign ? null : ticket.assigneeUserId },
          'support.claim_timeout_merchant',
          event.id,
          { actorUserId: row.userId, everyone: true },
        )
        await emitSupportTicketCsSyncInTx(tx, ticket, 'staff_revoked_claim_released')
      } else {
        await tx.supportTicket.update({
          where: { id: ticket.id },
          data: { assigneeUserId: null },
        })
      }
    }

    // Phase 4: single strictly monotonic Slot 8 batch lock (`id ASC EX`) across both channels.
    if (taskInvalidationTargets.length > 0) {
      await supersedeActiveTasksBatchInTx(tx, taskInvalidationTargets, 'superseded_by_staff_revoked', now)
    }

    // E5: proactively push zero-body cs.sync so active merchant views immediately re-auth and clear on 403/404.
    await emitCsSyncInTx(tx, row.userId, 'merchant', 'staff_revoked')
  })
}

export const removeStaff = (member: MerchantMember, staffId: number) =>
  revokeStaff(member.merchantId, { id: staffId }, member.userId)

export async function leaveShop(member: MerchantMember) {
  if (member.memberRole !== 'staff') throw conflict('店主不能退出自己的店铺')
  await revokeStaff(member.merchantId, { userId: member.userId }, member.userId)
}
