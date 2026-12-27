import { createHash, randomBytes } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { Prisma, type SupportTicket } from '@prisma/client'
import {
  readEffectiveDutyState,
  type CsDutyStatus,
  type CsMemberActor,
} from '../../lib/csAccessPolicy.js'
import {
  advancePresenceAfterStaffHired,
  clearPresenceAfterStaffRevoked,
  computeShopPgStateSignature,
  readMerchantShopPresence,
} from '../../lib/csPresenceSync.js'
import {
  lockMerchantCsDutyExclusive,
  lockMerchantRowShared,
  lockMerchantStaffExclusive,
  lockPreSalesConversationForUpdate,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { conflict, forbidden, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { supersedeActiveTasksBatchInTx, type CsTaskChannel } from '../customerServiceTasks/index.js'
import { isOperatingMerchant, merchantCapabilities } from '../merchantGovernance/accessPolicy.js'
import { lockUserRefreshSessionMutations } from '../auth/sessionService.js'
import {
  NotificationDispatcher,
  publishReadInvalidation,
  type SupportNotificationType,
} from '../notifications/dispatcher.js'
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
  /** Active `MerchantStaff.id` for staff members; `null` for the shop owner. */
  staffId: number | null
  canRead: boolean
  canWrite: boolean
  canInviteStaff: boolean
  /** Owner with `history.read` (includes suspended & read-only owners who must be able to disable shared-read). */
  canManageTeamPolicy: boolean
}

export type VerifiedMerchantMemberTx = CsMemberActor & {
  ownerUserId: number
  merchantStatus: string
  ownerRole: string
  canInviteStaff: boolean
  canManageTeamPolicy: boolean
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
      select: { id: true, merchant: { select: shopSelect } },
    })
  const merchant = staff?.merchant ?? owned
  if (!merchant) return null
  // The owner's ban suspends every member, as it does the owner's own shop.
  const banned = await isAccountBanned(merchant.userId)
  const capabilities = merchantCapabilities(merchant.status, banned, merchant.user.role)
  const canRead = capabilities.includes('history.read')
  const canWrite = capabilities.includes('orders.existing.write')
  const isOwner = !staff
  return {
    userId,
    merchantId: merchant.id,
    merchantName: merchant.name,
    ownerUserId: merchant.userId,
    memberRole: isOwner ? 'owner' : 'staff',
    staffId: staff ? staff.id : null,
    canRead,
    canWrite,
    canInviteStaff: isOwner && capabilities.includes('operations.read'),
    canManageTeamPolicy: isOwner && canRead,
  }
}

/**
 * `any`: membership alone, so staff can always leave a shop whatever its state.
 * `owner_read`: owner with `history.read` (allows disabling shared-read even when `canWrite` is false).
 */
export function requireMerchantMember(access: 'any' | 'read' | 'write' | 'owner' | 'owner_read') {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const member = await resolveMerchantMember(req.user!.userId)
      if (!member) throw forbidden('你不是任何店铺的成员')
      if (access !== 'any' && !member.canRead) throw forbidden('店铺当前不可处理订单会话')
      if ((access === 'write' || access === 'owner') && !member.canWrite) throw forbidden('店铺当前不可处理订单会话')
      if ((access === 'owner' || access === 'owner_read') && member.memberRole !== 'owner') {
        throw forbidden('只有店主可以管理客服与店铺协作设置')
      }
      res.locals.merchantMember = member
      next()
    } catch (err) {
      next(err)
    }
  }
}

export const memberOf = (res: Response) => res.locals.merchantMember as MerchantMember

async function verifyActiveMerchantMemberInTx(
  tx: Tx,
  member: MerchantMember,
  requiredCapability: 'history.read' | 'orders.existing.write',
  deniedMessage: string,
): Promise<VerifiedMerchantMemberTx> {
  const merchant = await tx.merchant.findUnique({
    where: { id: member.merchantId },
    select: { id: true, userId: true, status: true, user: { select: { role: true } } },
  })
  if (!merchant) throw forbidden('店铺不存在或不可操作')
  let staffId: number | null = null
  if (member.memberRole === 'owner') {
    if (merchant.userId !== member.userId) throw forbidden('你不再是该店铺的店主')
  } else {
    const activeStaff = await tx.merchantStaff.findFirst({
      where: { merchantId: member.merchantId, userId: member.userId, status: 'active' },
      select: { id: true },
    })
    if (!activeStaff) throw forbidden('你已不再是该店铺的在职客服')
    staffId = activeStaff.id
  }
  if (await isAccountBanned(member.userId, tx)) throw forbidden('账号已被封禁')
  const ownerBanned = merchant.userId === member.userId ? false : await isAccountBanned(merchant.userId, tx)
  const capabilities = merchantCapabilities(merchant.status, ownerBanned, merchant.user.role)
  if (!capabilities.includes(requiredCapability)) {
    throw forbidden(deniedMessage)
  }
  const canRead = capabilities.includes('history.read')
  const canWrite = capabilities.includes('orders.existing.write')
  const isOwner = member.memberRole === 'owner'
  return {
    userId: member.userId,
    merchantId: member.merchantId,
    ownerUserId: merchant.userId,
    merchantStatus: merchant.status,
    ownerRole: merchant.user.role,
    memberRole: member.memberRole,
    staffId,
    canRead,
    canWrite,
    canInviteStaff: isOwner && capabilities.includes('operations.read'),
    canManageTeamPolicy: isOwner && canRead,
  }
}

/**
 * Re-verify active shop membership, live ban status (member & owner), and
 * `orders.existing.write` capability INSIDE an already-locked transaction
 * (after holding Slot 3 account governance + Slot 3.5 merchant-staff SH + Slot 4 Merchant SH).
 * Returns the live verified actor including active `staffId`.
 */
export async function assertActiveMerchantMemberWriteInTx(
  tx: Tx,
  member: MerchantMember,
): Promise<VerifiedMerchantMemberTx> {
  return verifyActiveMerchantMemberInTx(tx, member, 'orders.existing.write', '店铺当前不可处理客服会话')
}

/**
 * Re-verify active shop membership, live ban status (member & owner), and
 * `history.read` capability INSIDE an already-locked transaction (Slot 3 ->
 * Slot 3.5 -> Slot 4 shared locks). Returns the live verified actor including active `staffId`.
 */
export async function assertActiveMerchantMemberReadInTx(
  tx: Tx,
  member: MerchantMember,
): Promise<VerifiedMerchantMemberTx> {
  return verifyActiveMerchantMemberInTx(tx, member, 'history.read', '店铺当前不可访问客服会话')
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
 * Merchant-side recipients:
 * - On an actively claimed conversation (`preferClaimant`): notifies ONLY the active claimant (never bystanders).
 * - On `owner` events (escalated / platform replied): notifies owner + assignee + active claimant (never bystanders).
 * - On `everyone` (unclaimed new ticket / release / timeout): notifies all shop members.
 * The actor never notifies themself.
 */
export async function notifyMerchantSide(
  tx: Tx,
  ticket: SupportTicket,
  type: SupportNotificationType,
  messageId: number,
  options: { actorUserId?: number | null; everyone?: boolean; owner?: boolean; preferClaimant?: boolean } = {},
) {
  const members = await merchantMemberIds(tx, ticket.merchantId!)
  const activeClaimant = ticket.receptionStatus === 'human_active'
    && ticket.claimedByUserId
    && members.includes(ticket.claimedByUserId)
    ? ticket.claimedByUserId
    : null
  const recipients = options.everyone
    ? members
    : options.preferClaimant && activeClaimant
      ? [activeClaimant]
      : options.owner
        ? [members[0], ticket.assigneeUserId, activeClaimant]
        : ticket.assigneeUserId ? [ticket.assigneeUserId] : members
  for (const userId of new Set(recipients)) {
    if (!userId || userId === options.actorUserId || userId === ticket.requesterUserId) continue
    await notifySupport(tx, ticket, type, { userId, role: 'merchant' }, messageId)
  }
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

/** Members the conversation can be assigned to; includes effective PG duty status & live presence. */
export async function assignableMembers(member: MerchantMember) {
  const [merchant, staffRows, shopPresence] = await Promise.all([
    prisma.merchant.findUniqueOrThrow({ where: { id: member.merchantId }, select: { userId: true } }),
    prisma.merchantStaff.findMany({
      where: { merchantId: member.merchantId, status: 'active' },
      select: { id: true, userId: true },
    }),
    readMerchantShopPresence({
      merchantId: member.merchantId,
      userId: member.userId,
      isOwner: member.memberRole === 'owner',
    }),
  ])
  const staffIdByUser = new Map<number, number>(staffRows.map((s) => [s.userId, s.id]))
  const presenceByUser = new Map(
    (shopPresence?.members ?? []).map((p) => [p.userId, p]),
  )
  const ids = [merchant.userId, ...staffRows.map((s) => s.userId)]
  const [users, dutyRows] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, nickname: true, email: true } }),
    prisma.merchantCsDutyState.findMany({
      where: { merchantId: member.merchantId, userId: { in: ids } },
      select: { userId: true, staffId: true, dutyStatus: true, statusUpdatedAt: true, version: true },
    }),
  ])
  const dutyByUser = new Map(dutyRows.map((d) => [d.userId, d]))
  return users.map((u) => {
    const isOwner = u.id === member.ownerUserId
    const effective = readEffectiveDutyState(dutyByUser.get(u.id) ?? null, {
      merchantId: member.merchantId,
      memberRole: isOwner ? 'owner' : 'staff',
      staffId: isOwner ? null : (staffIdByUser.get(u.id) ?? null),
    })
    const live = presenceByUser.get(u.id)
    return {
      id: u.id,
      nickname: u.nickname,
      email: member.memberRole === 'owner' ? u.email : null,
      role: isOwner ? 'owner' : 'staff',
      dutyStatus: effective.dutyStatus as CsDutyStatus,
      dutyStatusUpdatedAt: effective.statusUpdatedAt ? effective.statusUpdatedAt.toISOString() : null,
      isConnected: live ? live.isConnected : null,
      presenceState: live ? live.presenceState : ('unknown' as const),
    }
  })
}

export async function acceptInvite(userId: number, token: string) {
  try {
    const txResult = await prisma.$transaction(async (tx) => {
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
      await lockMerchantStaffExclusive(tx, invite.merchantId)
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
      const createdStaff = await tx.merchantStaff.create({
        data: { merchantId: invite.merchantId, userId, invitedByUserId: invitedBy.createdByUserId },
        select: { id: true },
      })
      // R5-P1-01: On re-hire, bind any existing prior-tenure duty row to the new MerchantStaff.id,
      // force `offline`, and advance version via canonical `nextVersion = existing.version + 1`.
      await lockMerchantCsDutyExclusive(tx, invite.merchantId, userId)
      const existingDuty = await tx.merchantCsDutyState.findUnique({
        where: { merchantId_userId: { merchantId: invite.merchantId, userId } },
        select: { version: true },
      })
      if (existingDuty) {
        const now = await readDbClockTimestamp(tx)
        await tx.merchantCsDutyState.update({
          where: { merchantId_userId: { merchantId: invite.merchantId, userId } },
          data: {
            staffId: createdStaff.id,
            dutyStatus: 'offline',
            statusUpdatedAt: now,
            updatedByUserId: userId,
            version: existingDuty.version + 1,
            updatedAt: now,
          },
        })
      }
      const expectedPgSignature = await computeShopPgStateSignature(tx, merchant.id)
      return {
        response: { merchantId: merchant.id, merchantName: merchant.name },
        newStaffId: createdStaff.id,
        expectedPgSignature,
      }
    })
    await advancePresenceAfterStaffHired({
      merchantId: txResult.response.merchantId,
      userId,
      newStaffId: txResult.newStaffId,
      expectedPgSignature: txResult.expectedPgSignature,
    })
    return txResult.response
  } catch (err) {
    // Two shops racing for the same user: the partial unique index decides.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict('你已经是某家店铺的客服，请先退出')
    throw err
  }
}

/**
 * Removal and leaving take effect immediately:
 * - Resets duty state to `offline` & advances version (`Slot 4.5 EX`).
 * - Releases open assignments/claims and unconditionally clears `lastHandledByUserId`/`lastHandledStaffId`
 *   across ALL statuses (including rows that raced to `closed` while waiting for Slot 5).
 * - Keeps historical `assigneeUserId` & prior `assigneeStaffId` on `closed` tickets for audit while
 *   guaranteeing zero prior-tenure resurrection upon re-hire.
 */
async function revokeStaff(merchantId: number, where: Prisma.MerchantStaffWhereInput, actorUserId: number) {
  let postCommit: {
    revokedUserId: number
    revokedStaffId: number
    prevDutyStatus: CsDutyStatus
    alreadyNotifiedMerchantUserIds: number[]
    expectedPgSignature: string | null
  } | null = null

  await prisma.$transaction(async (tx) => {
    postCommit = null
    await lockMerchantStaffExclusive(tx, merchantId)
    const row = await tx.merchantStaff.findFirst({ where: { ...where, merchantId, status: 'active' } })
    if (!row) throw notFound('客服不存在')
    const now = await readDbClockTimestamp(tx)

    // Slot 4 SH -> Slot 4.5 EX before touching duty state or Slot 5 conversations.
    await lockMerchantRowShared(tx, merchantId)
    await lockMerchantCsDutyExclusive(tx, merchantId, row.userId)

    await tx.merchantStaff.update({
      where: { id: row.id },
      data: { status: 'revoked', revokedAt: now, revokedByUserId: actorUserId },
    })

    // Always consume a duty version on revocation (absent 0 -> 1, existing v -> v + 1).
    const existingDuty = await tx.merchantCsDutyState.findUnique({
      where: { merchantId_userId: { merchantId, userId: row.userId } },
      select: { staffId: true, dutyStatus: true, statusUpdatedAt: true, version: true },
    })
    const prevDutyStatus = readEffectiveDutyState(existingDuty, {
      merchantId,
      memberRole: 'staff',
      staffId: row.id,
    }).dutyStatus
    const nextDutyVersion = (existingDuty?.version ?? 0) + 1
    await tx.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId, userId: row.userId } },
      create: {
        merchantId,
        userId: row.userId,
        staffId: row.id,
        dutyStatus: 'offline',
        statusUpdatedAt: now,
        updatedByUserId: actorUserId,
        version: nextDutyVersion,
        createdAt: now,
        updatedAt: now,
      },
      update: {
        staffId: row.id,
        dutyStatus: 'offline',
        statusUpdatedAt: now,
        updatedByUserId: actorUserId,
        version: nextDutyVersion,
        updatedAt: now,
      },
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

    const notifiedMerchantSet = new Set<number>()

    // Strictly monotonic 4-phase batch lock order (Slot 3.5 EX -> 4 SH -> 4.5 EX -> 5 EX -> 8 EX):
    // Query ALL statuses (including closed) so terminal `lastHandled*` is cleared even when
    // buyer/admin/auto close raced before Phase 1/2 acquired Slot 5 row locks.
    const [preSalesCandidates, ticketCandidates] = await Promise.all([
      tx.preSalesConversation.findMany({
        where: {
          merchantId,
          OR: [{ claimedByUserId: row.userId }, { lastHandledByUserId: row.userId }],
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
      tx.supportTicket.findMany({
        where: {
          merchantId,
          channel: 'merchant',
          OR: [
            { claimedByUserId: row.userId },
            { assigneeUserId: row.userId },
            { lastHandledByUserId: row.userId },
          ],
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
    ])

    // Phase 1: pre-lock all candidate PreSalesConversation rows in id ASC order.
    for (const candidate of preSalesCandidates) {
      await lockPreSalesConversationForUpdate(tx, candidate.id)
    }

    // Phase 2: pre-lock all candidate SupportTicket rows in id ASC order.
    const lockedTickets: SupportTicket[] = []
    for (const candidate of ticketCandidates) {
      lockedTickets.push(await lockTicket(tx, candidate.id))
    }

    // Phase 3: re-verify locked rows & mutate conversation/ticket state; collect Slot 8 targets.
    const taskInvalidationTargets: Array<{ channel: CsTaskChannel; conversationId: number }> = []

    for (const candidate of preSalesCandidates) {
      const conv = await tx.preSalesConversation.findUnique({ where: { id: candidate.id } })
      if (!conv) continue
      const clearActiveClaim = conv.status !== 'closed' && conv.claimedByUserId === row.userId
      const clearLastHandled = conv.lastHandledByUserId === row.userId || conv.lastHandledStaffId === row.id

      if (clearActiveClaim) {
        await tx.preSalesConversation.update({
          where: { id: conv.id },
          data: {
            receptionStatus: 'waiting_human',
            claimedByUserId: null,
            claimedAt: null,
            claimExpiresAt: null,
            lastHandledByUserId: null,
            lastHandledStaffId: null,
            claimEpoch: { increment: 1 },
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
            for (const uid of eligible) notifiedMerchantSet.add(uid)
          }
        }
      } else if (clearLastHandled) {
        await tx.preSalesConversation.update({
          where: { id: conv.id },
          data: {
            lastHandledByUserId: null,
            lastHandledStaffId: null,
            claimEpoch: { increment: 1 },
            version: { increment: 1 },
          },
        })
      }
    }

    for (const ticket of lockedTickets) {
      const clearLastHandled = ticket.lastHandledByUserId === row.userId || ticket.lastHandledStaffId === row.id
      if (ticket.status === 'closed') {
        // Keep `assigneeUserId` & historical `assigneeStaffId` for owner/admin audit;
        // unconditionally clear `lastHandled*` even when close raced with revocation.
        if (clearLastHandled) {
          await tx.supportTicket.update({
            where: { id: ticket.id },
            data: {
              lastHandledByUserId: null,
              lastHandledStaffId: null,
              claimEpoch: { increment: 1 },
              version: { increment: 1 },
            },
          })
        }
        continue
      }

      const clearAssign = ticket.assigneeUserId === row.userId
      const clearClaim = ticket.claimedByUserId === row.userId
      if (!clearAssign && !clearClaim && !clearLastHandled) continue

      if (clearClaim) {
        await tx.supportTicket.update({
          where: { id: ticket.id },
          data: {
            ...touchInternalData(now),
            receptionStatus: 'waiting_human',
            claimedByUserId: null,
            claimedAt: null,
            claimExpiresAt: null,
            lastHandledByUserId: null,
            lastHandledStaffId: null,
            claimEpoch: { increment: 1 },
            ...(clearAssign
              ? { assigneeUserId: null, assigneeStaffId: null, assignmentEpoch: { increment: 1 } }
              : {}),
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
        if (shopCanRead) {
          for (const uid of new Set(remainingMembers)) {
            if (uid === ticket.requesterUserId) continue
            if (!(await isAccountBanned(uid, tx))) notifiedMerchantSet.add(uid)
          }
        }
      } else {
        await tx.supportTicket.update({
          where: { id: ticket.id },
          data: {
            ...(clearAssign
              ? { assigneeUserId: null, assigneeStaffId: null, assignmentEpoch: { increment: 1 } }
              : {}),
            ...(clearLastHandled
              ? { lastHandledByUserId: null, lastHandledStaffId: null, claimEpoch: { increment: 1 } }
              : {}),
            version: { increment: 1 },
          },
        })
      }
    }

    // Phase 4: single strictly monotonic Slot 8 batch lock (`id ASC EX`) across both channels.
    if (taskInvalidationTargets.length > 0) {
      await supersedeActiveTasksBatchInTx(tx, taskInvalidationTargets, 'superseded_by_staff_revoked', now)
    }

    // E5: proactively push zero-body cs.sync so active merchant views & notification caches immediately purge.
    await emitCsSyncInTx(tx, row.userId, 'merchant', 'staff_revoked')
    notifiedMerchantSet.add(row.userId)

    const expectedPgSignature = await computeShopPgStateSignature(tx, merchantId)
    postCommit = {
      revokedUserId: row.userId,
      revokedStaffId: row.id,
      prevDutyStatus,
      alreadyNotifiedMerchantUserIds: [...notifiedMerchantSet],
      expectedPgSignature,
    }
  })

  if (postCommit) {
    const info = postCommit as {
      revokedUserId: number
      revokedStaffId: number
      prevDutyStatus: CsDutyStatus
      alreadyNotifiedMerchantUserIds: number[]
      expectedPgSignature: string | null
    }
    await publishReadInvalidation(info.revokedUserId)
    await clearPresenceAfterStaffRevoked({
      merchantId,
      revokedUserId: info.revokedUserId,
      revokedStaffId: info.revokedStaffId,
      prevDutyStatus: info.prevDutyStatus,
      alreadyNotifiedMerchantUserIds: info.alreadyNotifiedMerchantUserIds,
      expectedPgSignature: info.expectedPgSignature,
    })
  }
}

export const removeStaff = (member: MerchantMember, staffId: number) =>
  revokeStaff(member.merchantId, { id: staffId }, member.userId)

export async function leaveShop(member: MerchantMember) {
  if (member.memberRole !== 'staff') throw conflict('店主不能退出自己的店铺')
  await revokeStaff(member.merchantId, { userId: member.userId }, member.userId)
}
