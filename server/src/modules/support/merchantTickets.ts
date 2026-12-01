import { Prisma } from '@prisma/client'
import { maskEmail } from '../../lib/email.js'
import { conflict, notFound } from '../../lib/httpError.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import { discardUploads, recordAttachments, uploadImages, type ValidImage } from './attachments.js'
import { escalateInTx } from './conversations.js'
import { appendEvent, assertStatus, contentHash, idempotencyReused, lockTicket, notifySupport, touchData, type Tx } from './core.js'
import { merchantMemberIds, type MerchantMember } from './merchantMembers.js'
import type { merchantListQuerySchema } from './schema.js'
import { autoCloseAt } from './core.js'
import { discardUnrecorded } from './tickets.js'
import type { z } from 'zod'

// Summary only: delivery content and files never reach the merchant-side conversation view.
const ORDER_SUMMARY = {
  select: {
    id: true, orderNo: true, productNameSnapshot: true, offerNameSnapshot: true, status: true,
    deliveryModeSnapshot: true, createdAt: true, price: true,
  },
} as const
const INCLUDE = {
  order: ORDER_SUMMARY,
  requester: { select: { email: true, nickname: true } },
  assignee: { select: { id: true, nickname: true } },
} satisfies Prisma.SupportTicketInclude
type Row = Prisma.SupportTicketGetPayload<{ include: typeof INCLUDE }>

/** A member never handles a conversation they opened as a buyer of the same shop. */
function memberWhere(member: MerchantMember): Prisma.SupportTicketWhereInput {
  return { merchantId: member.merchantId, channel: 'merchant', requesterUserId: { not: member.userId } }
}

function serializeItem(t: Row, now = new Date()) {
  return {
    ticketNo: t.ticketNo,
    category: t.category,
    subject: t.subject,
    status: t.status,
    order: t.order,
    buyer: { email: maskEmail(t.requester.email), nickname: t.requester.nickname },
    assignee: t.assignee,
    escalatedAt: t.escalatedAt,
    firstResponseDueAt: t.firstResponseDueAt,
    firstRespondedAt: t.firstRespondedAt,
    overdue: t.status !== 'closed' && !t.firstRespondedAt && t.firstResponseDueAt < now,
    createdAt: t.createdAt,
    lastActivityAt: t.lastActivityAt,
    resolvedAt: t.resolvedAt,
    autoCloseAt: t.status === 'resolved' ? autoCloseAt(t.resolvedAt) : null,
    closedAt: t.closedAt,
  }
}

export async function listForMember(member: MerchantMember, query: z.infer<typeof merchantListQuerySchema>) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const views: Record<typeof query.view, Prisma.SupportTicketWhereInput> = {
    active: { status: { not: 'closed' } },
    mine: { status: { not: 'closed' }, assigneeUserId: member.userId },
    unassigned: { status: { not: 'closed' }, assigneeUserId: null },
    escalated: { status: { not: 'closed' }, escalatedAt: { not: null } },
    closed: { status: 'closed' },
    all: {},
  }
  const where = { AND: [memberWhere(member), views[query.view]] }
  const [items, total] = await Promise.all([
    prisma.supportTicket.findMany({
      where,
      include: INCLUDE,
      orderBy: query.view === 'closed' || query.view === 'all'
        ? [{ lastActivityAt: 'desc' }, { id: 'desc' }]
        : [{ firstResponseDueAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.supportTicket.count({ where }),
  ])
  const now = new Date()
  return { items: items.map((t) => serializeItem(t, now)), total, page, pageSize }
}

async function memberTicketId(member: MerchantMember, ticketNo: string, db: Tx | typeof prisma = prisma) {
  const ticket = await db.supportTicket.findFirst({ where: { ticketNo, ...memberWhere(member) }, select: { id: true } })
  if (!ticket) throw notFound('会话不存在')
  return ticket.id
}

export async function getForMember(member: MerchantMember, ticketNo: string) {
  const id = await memberTicketId(member, ticketNo)
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id }, include: INCLUDE })
  // Platform internal notes are excluded by the query itself.
  const messages = await prisma.supportTicketMessage.findMany({
    where: { ticketId: id, visibility: { in: ['public', 'merchant_internal'] } },
    include: {
      attachments: { select: { id: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
      author: { select: { id: true, nickname: true } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return {
    ...serializeItem(ticket),
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      visibility: m.visibility,
      author: m.authorUserId === ticket.requesterUserId
        ? 'buyer'
        : m.authorRole === 'admin' ? 'platform' : m.authorRole === 'system' ? 'system' : 'merchant',
      // Colleagues are named by nickname only; the platform stays anonymous.
      authorName: m.authorRole === 'merchant' ? m.author?.nickname ?? `成员 #${m.authorUserId}` : null,
      body: m.body,
      eventCode: m.eventCode,
      createdAt: m.createdAt,
      attachments: m.attachments,
    })),
  }
}

export async function findMemberAttachment(member: MerchantMember, ticketNo: string, attachmentId: number) {
  const attachment = await prisma.supportTicketAttachment.findFirst({
    where: { id: attachmentId, ticket: { ticketNo, ...memberWhere(member) }, message: { visibility: { in: ['public', 'merchant_internal'] } } },
    include: { storedObject: { select: { providerConfigId: true } } },
  })
  if (!attachment) throw notFound('附件不存在')
  return attachment
}

/** Runs one member command on the locked conversation of this shop. */
async function memberCommand<T>(member: MerchantMember, ticketNo: string, run: (tx: Tx, ticket: Awaited<ReturnType<typeof lockTicket>>) => Promise<T>) {
  const id = await memberTicketId(member, ticketNo)
  await prisma.$transaction(async (tx) => run(tx, await lockTicket(tx, id)))
  return getForMember(member, ticketNo)
}

function assertNotEscalated(ticket: { escalatedAt: Date | null }) {
  if (ticket.escalatedAt) throw conflict('平台已介入，结案由平台处理')
}

export async function replyAsMember(
  member: MerchantMember,
  ticketNo: string,
  input: { body: string; internal: boolean },
  images: ValidImage[],
  requestKey: string,
) {
  const hash = contentHash({ ticketNo, ...input, images: images.map((i) => i.sha256) })
  const prior = await prisma.supportTicketMessage.findUnique({
    where: { authorUserId_requestKey: { authorUserId: member.userId, requestKey } },
  })
  if (prior) {
    if (prior.requestHash !== hash) throw idempotencyReused()
    return getForMember(member, ticketNo)
  }
  const uploads = await uploadImages(images)
  try {
    const result = await memberCommand(member, ticketNo, async (tx, ticket) => {
      const raced = await tx.supportTicketMessage.findUnique({
        where: { authorUserId_requestKey: { authorUserId: member.userId, requestKey } },
      })
      if (raced) {
        if (raced.requestHash !== hash) throw idempotencyReused()
        return
      }
      if (input.internal) assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能备注')
      else assertStatus(ticket, ['open', 'waiting_requester'], '已解决的会话不能再公开回复')
      const now = new Date()
      const message = await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorUserId: member.userId,
          authorRole: 'merchant',
          kind: 'message',
          visibility: input.internal ? 'merchant_internal' : 'public',
          body: input.body,
          requestKey,
          requestHash: hash,
        },
      })
      await recordAttachments(tx, ticket.id, message.id, uploads)
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: input.internal
          ? touchData(now)
          : { ...touchData(now), status: 'waiting_requester', firstRespondedAt: ticket.firstRespondedAt ?? now },
      })
      if (!input.internal)
        await notifySupport(tx, ticket, 'support.merchant_replied_requester', { userId: ticket.requesterUserId, role: 'user' }, message.id)
    })
    await discardUnrecorded(uploads)
    return result
  } catch (err) {
    await discardUploads(uploads)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw idempotencyReused()
    throw err
  }
}

export function assignAsMember(member: MerchantMember, ticketNo: string, assigneeUserId: number | null) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能分派')
    if (assigneeUserId !== null) {
      const members = await merchantMemberIds(tx, member.merchantId)
      if (!members.includes(assigneeUserId) || assigneeUserId === ticket.requesterUserId)
        throw conflict('只能分派给本店的店主或客服')
    }
    const event = await appendEvent(tx, ticket.id, 'assigned', assigneeUserId === null ? '已取消分派' : '已分派处理人', 'merchant_internal')
    await tx.supportTicket.update({ where: { id: ticket.id }, data: { ...touchData(), assigneeUserId } })
    if (assigneeUserId !== null && assigneeUserId !== member.userId)
      await notifySupport(tx, ticket, 'support.assigned_merchant', { userId: assigneeUserId, role: 'merchant' }, event.id)
  })
}

export function resolveAsMember(member: MerchantMember, ticketNo: string, note: string | undefined) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester'], '当前状态不能标记为已解决')
    const now = new Date()
    if (note) {
      await tx.supportTicketMessage.create({
        data: { ticketId: ticket.id, authorUserId: member.userId, authorRole: 'merchant', kind: 'message', visibility: 'public', body: note },
      })
    }
    const event = await appendEvent(tx, ticket.id, 'resolved', '商家已标记为已解决，3 天内无回复将自动关闭')
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: { ...touchData(now), status: 'resolved', resolvedAt: now, firstRespondedAt: ticket.firstRespondedAt ?? now },
    })
    await notifySupport(tx, ticket, 'support.resolved_requester', { userId: ticket.requesterUserId, role: 'user' }, event.id)
  })
}

export function closeAsMember(member: MerchantMember, ticketNo: string, reason: string) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能关闭')
    const now = new Date()
    await tx.supportTicketMessage.create({
      data: { ticketId: ticket.id, authorUserId: member.userId, authorRole: 'merchant', kind: 'message', visibility: 'merchant_internal', body: `关闭原因：${reason}` },
    })
    await appendEvent(tx, ticket.id, 'closed_by_merchant', '商家已关闭该会话')
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: { ...touchData(now), status: 'closed', closedAt: now, closeReason: 'merchant_closed' },
    })
  })
}

export function escalateAsMember(member: MerchantMember, ticketNo: string) {
  return memberCommand(member, ticketNo, (tx, ticket) => escalateInTx(tx, ticket, { role: 'merchant', userId: member.userId }))
}
