import type { Prisma, SupportTicket } from '@prisma/client'
import { countSupportUnreadByTicketIds } from '../../lib/conversationReadState.js'
import { badRequest, conflict, HttpError, notFound } from '../../lib/httpError.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import { authorization } from '../adminAuthorization/service.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { commandInTx, writeGovernanceAudit } from '../governance/common.js'
import {
  discardUnrecorded,
  discardUploadsOnPreCommitError,
  recordAttachments,
  uploadImages,
  type ValidImage,
} from './attachments.js'
import {
  appendEvent,
  assertStatus,
  emitSupportTicketCsSyncInTx,
  lockTicket,
  notifySupport,
  touchInternalData,
  touchVisibleData,
  type Tx,
} from './core.js'
import { BAN_APPEAL_CATEGORY, ESCALATION_RESPONSE_MS, type adminListQuerySchema } from './schema.js'
import { MESSAGE_INCLUDE, serializeAdminListItem, serializeAdminTicket } from './serializers.js'
import { sendAppealUpdateMail } from './banAppeal.js'
import { notifyMerchantSide } from './merchantMembers.js'
import type { z } from 'zod'

const PERSON = { select: { id: true, email: true, nickname: true } } as const
const ADMIN_INCLUDE = {
  order: { select: { id: true, orderNo: true } },
  requester: PERSON,
  assignee: PERSON,
  merchant: { select: { id: true, name: true, status: true } },
} satisfies Prisma.SupportTicketInclude

type AdminListQuery = z.infer<typeof adminListQuerySchema>

/**
 * Platform tickets are late without a first reply in 24h; escalated conversations
 * are late without a platform reply 24h after escalation.
 */
function overdueWhere(now: Date): Prisma.SupportTicketWhereInput {
  return {
    status: { not: 'closed' },
    OR: [
      { channel: 'platform', firstRespondedAt: null, firstResponseDueAt: { lt: now } },
      { channel: 'merchant', platformRespondedAt: null, escalatedAt: { lt: new Date(now.getTime() - ESCALATION_RESPONSE_MS) } },
    ],
  }
}

const CHANNEL_WHERE: Record<AdminListQuery['channel'], Prisma.SupportTicketWhereInput> = {
  queue: { OR: [{ channel: 'platform' }, { channel: 'merchant', escalatedAt: { not: null } }] },
  platform: { channel: 'platform' },
  merchant: { channel: 'merchant' },
  escalated: { channel: 'merchant', escalatedAt: { not: null } },
}

export async function listTickets(adminId: number, query: AdminListQuery) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const now = new Date()
  const and: Prisma.SupportTicketWhereInput[] = [CHANNEL_WHERE[query.channel]]
  if (query.status === 'active') and.push({ status: { not: 'closed' } })
  else if (query.status !== 'all') and.push({ status: query.status })
  if (query.assignee === 'me') and.push({ assigneeUserId: adminId })
  if (query.assignee === 'unassigned') and.push({ assigneeUserId: null })
  if (query.category) and.push({ category: query.category })
  if (query.requesterRole) and.push({ requesterRole: query.requesterRole })
  if (query.overdue === 'true') and.push(overdueWhere(now))
  if (query.q) {
    and.push({
      OR: [{ ticketNo: query.q.toUpperCase() }, { requester: { email: { contains: query.q, mode: 'insensitive' } } }],
    })
  }
  const where: Prisma.SupportTicketWhereInput = { AND: and }
  const orderBy: Prisma.SupportTicketOrderByWithRelationInput[] =
    query.status === 'closed' || query.status === 'all'
      ? [{ lastActivityAt: 'desc' }, { id: 'desc' }]
      : [{ firstResponseDueAt: 'asc' }, { id: 'asc' }]
  const [items, total] = await Promise.all([
    prisma.supportTicket.findMany({ where, include: ADMIN_INCLUDE, orderBy, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.supportTicket.count({ where }),
  ])
  const unreadMap = await countSupportUnreadByTicketIds(prisma, adminId, 'admin', items.map((t) => t.id))
  return { items: items.map((t) => serializeAdminListItem(t, now, unreadMap.get(t.id) ?? 0)), total, page, pageSize }
}

export async function queueSummary() {
  const now = new Date()
  const [unassigned, overdue] = await Promise.all([
    prisma.supportTicket.count({ where: { channel: 'platform', status: { not: 'closed' }, assigneeUserId: null } }),
    prisma.supportTicket.count({ where: overdueWhere(now) }),
  ])
  return { unassigned, overdue }
}

/** Before escalation a conversation belongs to the merchant; the platform may only read and note. */
function assertPlatformMayAct(ticket: SupportTicket) {
  if (ticket.channel === 'merchant' && !ticket.escalatedAt) throw conflict('该订单会话尚未申请平台介入')
}

/** On a conversation the merchant's first reply stays theirs; the platform's is tracked separately. */
function platformResponded(ticket: SupportTicket, now: Date) {
  return ticket.channel === 'merchant'
    ? { platformRespondedAt: ticket.platformRespondedAt ?? now }
    : { firstRespondedAt: ticket.firstRespondedAt ?? now }
}

async function ticketIdByNo(db: Tx | typeof prisma, ticketNo: string) {
  const ticket = await db.supportTicket.findUnique({ where: { ticketNo }, select: { id: true } })
  if (!ticket) throw notFound('工单不存在')
  return ticket.id
}

export async function getTicket(
  ticketNo: string,
  db: Tx | typeof prisma = prisma,
  options?: { afterMessageId?: number; adminId?: number },
) {
  const ticket = await db.supportTicket.findUnique({ where: { ticketNo }, include: ADMIN_INCLUDE })
  if (!ticket) throw notFound('工单不存在')
  const [messages, order, ban, unreadMap] = await Promise.all([
    db.supportTicketMessage.findMany({
      where: {
        ticketId: ticket.id,
        ...(options?.afterMessageId != null ? { id: { gt: options.afterMessageId } } : {}),
      },
      include: MESSAGE_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    // Summary only: delivery content stays behind orders.delivery.read on the order detail route.
    ticket.orderId
      ? db.order.findUnique({
          where: { id: ticket.orderId },
          select: { id: true, orderNo: true, status: true, productNameSnapshot: true },
        })
      : null,
    ticket.accountBanId
      ? db.accountBan.findUnique({
          where: { id: ticket.accountBanId },
          select: {
            id: true,
            reasonCode: true,
            reason: true,
            startsAt: true,
            expiresAt: true,
            createdAt: true,
            releasedAt: true,
            releaseReason: true,
            creator: PERSON,
          },
        })
      : null,
    options?.adminId != null
      ? countSupportUnreadByTicketIds(db, options.adminId, 'admin', [ticket.id])
      : Promise.resolve(null),
  ])
  const unreadCount = unreadMap ? (unreadMap.get(ticket.id) ?? 0) : undefined
  return { ...serializeAdminTicket(ticket, messages, order, unreadCount), ban }
}

/** Runs one admin command transaction under the governance receipt, audit log and ticket row lock. */
async function runAdminCommandTx(
  adminId: number,
  ticketNo: string,
  scope: string,
  key: string,
  input: Record<string, unknown>,
  run: (tx: Tx, ticket: Awaited<ReturnType<typeof lockTicket>>) => Promise<Prisma.InputJsonObject>,
) {
  await prisma.$transaction(async (tx) => {
    const ticketId = await ticketIdByNo(tx, ticketNo)
    await commandInTx(tx, adminId, scope, key, { ticketNo, ...input }, async () => {
      const ticket = await lockTicket(tx, ticketId)
      const detail = await run(tx, ticket)
      await writeGovernanceAudit(tx, adminId, scope, 'support_ticket', ticket.id, { ticketNo, ...detail })
      return { ticketNo }
    })
  })
}

async function adminCommand(
  adminId: number,
  ticketNo: string,
  scope: string,
  key: string,
  input: Record<string, unknown>,
  run: (tx: Tx, ticket: Awaited<ReturnType<typeof lockTicket>>) => Promise<Prisma.InputJsonObject>,
) {
  await runAdminCommandTx(adminId, ticketNo, scope, key, input, run)
  return getTicket(ticketNo, prisma, { adminId })
}

export async function reply(
  adminId: number,
  ticketNo: string,
  input: { body: string; internal: boolean },
  images: ValidImage[],
  key: string,
) {
  const uploads = await uploadImages(images)
  let mailAppeal = false
  try {
    await runAdminCommandTx(
      adminId,
      ticketNo,
      input.internal ? 'support.ticket.noted' : 'support.ticket.replied',
      key,
      { body: input.body, internal: input.internal, images: images.map((i) => i.sha256) },
      async (tx, ticket) => {
        if (input.internal) assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能备注')
        else {
          assertPlatformMayAct(ticket)
          assertStatus(ticket, ['open', 'waiting_requester'], '已解决的工单不能再公开回复')
        }
        const now = new Date()
        const message = await tx.supportTicketMessage.create({
          data: {
            ticketId: ticket.id,
            authorUserId: adminId,
            authorRole: 'admin',
            kind: 'message',
            visibility: input.internal ? 'internal' : 'public',
            body: input.body,
            createdAt: now,
          },
        })
        await recordAttachments(tx, ticket.id, message.id, uploads)
        await tx.supportTicket.update({
          where: { id: ticket.id },
          data: input.internal
            ? touchInternalData(now)
            : { ...touchVisibleData(now), status: 'waiting_requester', ...platformResponded(ticket, now) },
        })
        if (!input.internal && ticket.channel === 'merchant') {
          await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_admin_reply', now)
          await notifyMerchantSide(tx, ticket, 'support.platform_replied_merchant', message.id, { owner: true })
        }
        mailAppeal = !input.internal && ticket.category === BAN_APPEAL_CATEGORY
        if (!input.internal)
          await notifySupport(tx, ticket, 'support.replied_requester', { userId: ticket.requesterUserId, role: ticket.requesterRole as 'user' | 'merchant' }, message.id)
        await emitSupportTicketCsSyncInTx(tx, ticket, input.internal ? 'support_admin_note' : 'support_admin_reply')
        return { messageId: message.id, internal: input.internal }
      },
    )
  } catch (err) {
    await discardUploadsOnPreCommitError(uploads, err)
    throw err
  }
  await discardUnrecorded(uploads)
  if (mailAppeal) await sendAppealUpdateMail(ticketNo)
  return getTicket(ticketNo, prisma, { adminId })
}

export async function assign(adminId: number, ticketNo: string, assigneeUserId: number | null, key: string) {
  return adminCommand(adminId, ticketNo, 'support.ticket.assigned', key, { assigneeUserId }, async (tx, ticket) => {
    if (ticket.channel === 'merchant') throw conflict('订单会话由商家分派处理人')
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能分派')
    if (assigneeUserId !== null) {
      const auth = await authorization(assigneeUserId, tx)
      if (!auth?.permissions.includes('support.handle')) throw conflict('只能分派给有工单处理权限的管理员')
    }
    const event = await appendEvent(
      tx,
      ticket.id,
      'assigned',
      assigneeUserId === null ? '已取消分派' : `已分派给管理员 #${assigneeUserId}`,
      'internal',
    )
    await tx.supportTicket.update({ where: { id: ticket.id }, data: { ...touchInternalData(), assigneeUserId } })
    if (assigneeUserId !== null && assigneeUserId !== adminId)
      await notifySupport(tx, ticket, 'support.assigned_admin', { userId: assigneeUserId, role: 'admin' }, event.id)
    await emitSupportTicketCsSyncInTx(tx, { ...ticket, assigneeUserId }, 'support_admin_assigned')
    return { assigneeUserId }
  })
}

export async function setPriority(adminId: number, ticketNo: string, priority: 'normal' | 'high', key: string) {
  return adminCommand(adminId, ticketNo, 'support.ticket.priority', key, { priority }, async (tx, ticket) => {
    assertPlatformMayAct(ticket)
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能调整优先级')
    await tx.supportTicket.update({ where: { id: ticket.id }, data: { ...touchInternalData(), priority } })
    return { priority }
  })
}

/**
 * The ticket never changes the ban; it only records an outcome that must match
 * the ban as it stands. FOR SHARE waits out an in-flight release (ticket → ban;
 * releaseBan never locks tickets, so no cycle).
 */
async function assertAppealOutcome(tx: Tx, accountBanId: string, outcome: AppealOutcome) {
  await tx.$queryRaw`SELECT "id" FROM "AccountBan" WHERE "id" = ${accountBanId}::uuid FOR SHARE`
  const ban = await tx.accountBan.findUniqueOrThrow({ where: { id: accountBanId } })
  const releasedByAdmin = ban.releasedAt !== null && ban.releaseReason !== 'expired'
  if (outcome === 'released' && !releasedByAdmin)
    throw new HttpError(409, 'STATE_CONFLICT', '该封禁尚未解除，请先由有封禁权限的管理员解封')
  if (outcome === 'upheld' && releasedByAdmin) throw new HttpError(409, 'STATE_CONFLICT', '该封禁已被解除，结论应为已解封')
}

type AppealOutcome = 'upheld' | 'released'
const APPEAL_RESOLVED_TEXT: Record<AppealOutcome, string> = {
  upheld: '申诉复核完成：维持原处罚，此结果为终审',
  released: '申诉复核完成：已解除封禁',
}

export async function resolve(
  adminId: number,
  ticketNo: string,
  input: { note?: string; appealOutcome?: AppealOutcome },
  key: string,
) {
  const { note, appealOutcome } = input
  let mailAppeal = false
  const result = await adminCommand(adminId, ticketNo, 'support.ticket.resolved', key, { note: note ?? null, appealOutcome: appealOutcome ?? null }, async (tx, ticket) => {
    assertPlatformMayAct(ticket)
    assertStatus(ticket, ['open', 'waiting_requester'], '当前状态不能标记为已解决')
    const isAppeal = ticket.category === BAN_APPEAL_CATEGORY
    if (isAppeal && !appealOutcome) throw badRequest('请选择申诉结论')
    if (!isAppeal && appealOutcome) throw badRequest('只有封禁申诉需要填写结论')
    if (isAppeal) await assertAppealOutcome(tx, ticket.accountBanId!, appealOutcome!)
    mailAppeal = isAppeal
    const now = new Date()
    if (note) {
      await tx.supportTicketMessage.create({
        data: { ticketId: ticket.id, authorUserId: adminId, authorRole: 'admin', kind: 'message', visibility: 'public', body: note, createdAt: now },
      })
    }
    const event = await appendEvent(
      tx,
      ticket.id,
      'resolved',
      isAppeal ? APPEAL_RESOLVED_TEXT[appealOutcome!] : '平台已标记为已解决，3 天内无回复将自动关闭',
      'public',
      now,
    )
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        ...touchVisibleData(now),
        status: 'resolved',
        resolvedAt: now,
        ...platformResponded(ticket, now),
        appealOutcome: appealOutcome ?? null,
        receptionStatus: ticket.receptionStatus === 'human_active' ? 'waiting_human' : ticket.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastHandledByUserId:
          ticket.receptionStatus === 'human_active' && ticket.claimedByUserId !== null
            ? ticket.claimedByUserId
            : ticket.lastHandledByUserId,
        lastHandledStaffId: ticket.lastHandledStaffId,
        claimEpoch: { increment: 1 },
        clarifyConsecutive: 0,
      },
    })
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_resolve', now)
    await notifySupport(tx, ticket, 'support.resolved_requester', { userId: ticket.requesterUserId, role: ticket.requesterRole as 'user' | 'merchant' }, event.id)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_admin_resolved')
    return appealOutcome ? { appealOutcome } : {}
  })
  if (mailAppeal) await sendAppealUpdateMail(ticketNo)
  return result
}

export async function close(adminId: number, ticketNo: string, reason: string, key: string) {
  return adminCommand(adminId, ticketNo, 'support.ticket.closed', key, { reason }, async (tx, ticket) => {
    assertPlatformMayAct(ticket)
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能关闭')
    const now = new Date()
    // The reason is for staff; the requester only sees that the platform closed it.
    await tx.supportTicketMessage.create({
      data: { ticketId: ticket.id, authorUserId: adminId, authorRole: 'admin', kind: 'message', visibility: 'internal', body: `关闭原因：${reason}`, createdAt: now },
    })
    await appendEvent(tx, ticket.id, 'closed_by_platform', '平台已关闭该工单', 'public', now)
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        ...touchVisibleData(now),
        status: 'closed',
        closedAt: now,
        closeReason: 'admin_closed',
        receptionStatus: ticket.receptionStatus === 'human_active' ? 'waiting_human' : ticket.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastHandledByUserId:
          ticket.receptionStatus === 'human_active' && ticket.claimedByUserId !== null
            ? ticket.claimedByUserId
            : ticket.lastHandledByUserId,
        lastHandledStaffId: ticket.lastHandledStaffId,
        claimEpoch: { increment: 1 },
        clarifyConsecutive: 0,
      },
    })
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_close', now)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_admin_closed')
    return { reason }
  })
}

export async function findAdminAttachment(ticketNo: string, attachmentId: number) {
  const attachment = await prisma.supportTicketAttachment.findFirst({
    where: { id: attachmentId, ticket: { ticketNo } },
    include: { storedObject: { select: { providerConfigId: true } } },
  })
  if (!attachment) throw notFound('附件不存在')
  return attachment
}

export async function assignableAdmins() {
  const admins = await prisma.user.findMany({
    where: { role: 'admin', adminAuthorization: { isNot: null } },
    select: { id: true, email: true, nickname: true },
    orderBy: { id: 'asc' },
  })
  const result = []
  for (const admin of admins) {
    const auth = await authorization(admin.id)
    if (auth?.permissions.includes('support.handle')) result.push(admin)
  }
  return result
}
