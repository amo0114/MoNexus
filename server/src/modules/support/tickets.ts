import { Prisma, type SupportTicket } from '@prisma/client'
import { businessNumber } from '../../lib/businessNumber.js'
import { countSupportUnreadByTicketIds } from '../../lib/conversationReadState.js'
import { badRequest, conflict, forbidden, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { discardUploads, recordAttachments, uploadImages, type ValidImage } from './attachments.js'
import {
  appendEvent,
  assertStatus,
  contentHash,
  emitSupportTicketCsSyncInTx,
  idempotencyReused,
  lockTicket,
  maybeEnqueueAfterSalesAiTaskInTx,
  normalizeSupportAiDisclosureVersion,
  notifySupport,
  touchData,
  type Tx,
} from './core.js'
import {
  BAN_APPEAL_CATEGORY,
  CATEGORIES_BY_ROLE,
  FIRST_RESPONSE_MS,
  MAX_APPEAL_SUPPLEMENTS,
  MAX_OPEN_TICKETS,
  type CreateTicketInput,
} from './schema.js'
import { notifyMerchantSide } from './merchantMembers.js'
import { MESSAGE_INCLUDE, serializeRequesterListItem, serializeRequesterTicket } from './serializers.js'
import { resolvePagination } from '../../lib/pagination.js'

const ORDER_SUMMARY = { order: { select: { id: true, orderNo: true } }, merchant: { select: { name: true } } } as const

async function ownedTicket(db: Tx | typeof prisma, userId: number, ticketNo: string) {
  const ticket = await db.supportTicket.findFirst({ where: { ticketNo, requesterUserId: userId } })
  if (!ticket) throw notFound('工单不存在')
  return ticket
}

export async function getMyTicket(
  userId: number,
  ticketNo: string,
  db: Tx | typeof prisma = prisma,
  afterMessageId?: number,
) {
  const ticket = await db.supportTicket.findFirst({
    where: { ticketNo, requesterUserId: userId },
    include: ORDER_SUMMARY,
  })
  if (!ticket) throw notFound('工单不存在')
  // Internal notes are excluded by the query itself, never filtered after loading.
  const [messages, unreadMap] = await Promise.all([
    db.supportTicketMessage.findMany({
      where: {
        ticketId: ticket.id,
        visibility: 'public',
        ...(afterMessageId != null ? { id: { gt: afterMessageId } } : {}),
      },
      include: MESSAGE_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    countSupportUnreadByTicketIds(db, userId, 'buyer', [ticket.id]),
  ])
  return serializeRequesterTicket(ticket, messages, { unreadCount: unreadMap.get(ticket.id) ?? 0 })
}

export async function listMyTickets(userId: number, query: { status: 'active' | 'closed' | 'all'; page?: number; pageSize?: number }) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const where: Prisma.SupportTicketWhereInput = {
    requesterUserId: userId,
    ...(query.status === 'active' ? { status: { not: 'closed' } } : query.status === 'closed' ? { status: 'closed' } : {}),
  }
  const [items, total] = await Promise.all([
    prisma.supportTicket.findMany({
      where,
      include: ORDER_SUMMARY,
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.supportTicket.count({ where }),
  ])
  const unreadMap = await countSupportUnreadByTicketIds(prisma, userId, 'buyer', items.map((t) => t.id))
  return { items: items.map((t) => serializeRequesterListItem(t, unreadMap.get(t.id) ?? 0)), total, page, pageSize }
}

async function resolveRequester(userId: number, input: CreateTicketInput) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, merchant: { select: { id: true } } },
  })
  if (!user) throw notFound('用户不存在')
  if (user.role === 'admin') throw forbidden('管理员不能提交工单')
  if (input.requesterRole === 'merchant' && !user.merchant) throw forbidden('只有商家可以以商家身份提交工单')
  if (!CATEGORIES_BY_ROLE[input.requesterRole].includes(input.category)) throw badRequest('问题类别无效')
  const merchantId = input.requesterRole === 'merchant' ? user.merchant!.id : null
  if (input.orderId) {
    const order = await prisma.order.findUnique({ where: { id: input.orderId }, select: { userId: true, merchantId: true } })
    const owned = merchantId ? order?.merchantId === merchantId : order?.userId === userId
    if (!owned) throw notFound('订单不存在')
  }
  return { merchantId }
}

function createHashOf(input: CreateTicketInput, images: ValidImage[]) {
  return contentHash({ ...input, orderId: input.orderId ?? null, images: images.map((i) => i.sha256) })
}

export async function createTicket(userId: number, input: CreateTicketInput, images: ValidImage[], requestKey: string) {
  const { merchantId } = await resolveRequester(userId, input)
  const hash = createHashOf(input, images)
  const replayed = await prisma.supportTicket.findUnique({
    where: { requesterUserId_requestKey: { requesterUserId: userId, requestKey } },
  })
  if (replayed) {
    if (replayed.requestHash !== hash) throw idempotencyReused()
    return getMyTicket(userId, replayed.ticketNo)
  }

  const uploads = await uploadImages(images)
  try {
    const ticketNo = await prisma.$transaction(async (tx) => {
      // Serializes this requester's creates so the open-ticket cap and replay check cannot race.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support-requester:${userId}`}, 0))`
      const raced = await tx.supportTicket.findUnique({
        where: { requesterUserId_requestKey: { requesterUserId: userId, requestKey } },
      })
      if (raced) {
        if (raced.requestHash !== hash) throw idempotencyReused()
        return raced.ticketNo
      }
      // Order conversations have their own cap (conversations.ts).
      const open = await tx.supportTicket.count({ where: { requesterUserId: userId, channel: 'platform', status: { not: 'closed' } } })
      if (open >= MAX_OPEN_TICKETS) throw conflict(`最多同时保留 ${MAX_OPEN_TICKETS} 个未关闭工单，请先确认或撤回已有工单`)
      const now = new Date()
      const ticket = await tx.supportTicket.create({
        data: {
          ticketNo: businessNumber('MNTK', now),
          requesterUserId: userId,
          requesterRole: input.requesterRole,
          merchantId,
          orderId: input.orderId ?? null,
          category: input.category,
          subject: input.subject,
          firstResponseDueAt: new Date(now.getTime() + FIRST_RESPONSE_MS),
          lastActivityAt: now,
          requestKey,
          requestHash: hash,
        },
      })
      const message = await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorUserId: userId,
          authorRole: input.requesterRole,
          kind: 'message',
          visibility: 'public',
          body: input.body,
        },
      })
      await recordAttachments(tx, ticket.id, message.id, uploads)
      await emitSupportTicketCsSyncInTx(tx, ticket, 'support_ticket_created')
      return ticket.ticketNo
    })
    await discardUnrecorded(uploads)
    return getMyTicket(userId, ticketNo)
  } catch (err) {
    await discardUploads(uploads)
    throw err
  }
}

/** A replay that won the race leaves our fresh uploads unreferenced. */
export async function discardUnrecorded(uploads: Awaited<ReturnType<typeof uploadImages>>) {
  if (uploads.length === 0) return
  const keys = uploads.map((u) => u.objectKey)
  const [recordedAttachments, recordedObjects] = await Promise.all([
    prisma.supportTicketAttachment.findMany({
      where: { objectKey: { in: keys } },
      select: { objectKey: true },
    }),
    prisma.storedObject.findMany({
      where: { objectKey: { in: keys }, status: { not: 'deleted' } },
      select: { objectKey: true },
    }),
  ])
  const keep = new Set([
    ...recordedAttachments.map((r) => r.objectKey),
    ...recordedObjects.map((r) => r.objectKey),
  ])
  await discardUploads(uploads.filter((u) => !keep.has(u.objectKey)))
}

export async function replyAsRequester(
  userId: number,
  ticketNo: string,
  body: string,
  images: ValidImage[],
  requestKey: string,
  aiDisclosureVersionRaw?: string,
) {
  const disclosureVersion = normalizeSupportAiDisclosureVersion(aiDisclosureVersionRaw)
  const ticket = await ownedTicket(prisma, userId, ticketNo)
  const hash = contentHash({
    ticketNo,
    body,
    ...(disclosureVersion ? { aiDisclosureVersion: disclosureVersion } : {}),
    images: images.map((i) => i.sha256),
  })
  const prior = await prisma.supportTicketMessage.findUnique({
    where: { authorUserId_requestKey: { authorUserId: userId, requestKey } },
  })
  if (prior) {
    if (prior.ticketId !== ticket.id || prior.requestHash !== hash) throw idempotencyReused()
    return getMyTicket(userId, ticketNo)
  }

  const uploads = await uploadImages(images)
  try {
    await prisma.$transaction(async (tx) => {
      // P1-04: acquire Order FOR SHARE (Slot 4) BEFORE SupportTicket FOR UPDATE (Slot 5)
      // to keep canonical `Order -> SupportTicket` order whenever an AI task insert validates its Order FK.
      if (ticket.channel === 'merchant' && ticket.orderId != null) {
        await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${ticket.orderId} FOR SHARE`
      }
      const locked = await lockTicket(tx, ticket.id)
      if (locked.channel === 'merchant' && locked.orderId !== ticket.orderId) {
        throw conflict('订单会话状态已变更，请刷新后重试')
      }
      const raced = await tx.supportTicketMessage.findUnique({
        where: { authorUserId_requestKey: { authorUserId: userId, requestKey } },
      })
      if (raced) {
        if (raced.ticketId !== ticket.id || raced.requestHash !== hash) throw idempotencyReused()
        return
      }
      if (locked.category === BAN_APPEAL_CATEGORY) await assertAppealSupplement(tx, locked, userId)
      else assertStatus(locked, ['open', 'waiting_requester', 'resolved'], '当前状态不能回复')
      const now = new Date()
      const message = await tx.supportTicketMessage.create({
        data: {
          ticketId: locked.id,
          authorUserId: userId,
          authorRole: locked.requesterRole,
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body,
          aiDisclosureVersion: disclosureVersion,
          requestKey,
          requestHash: hash,
        },
      })
      await recordAttachments(tx, locked.id, message.id, uploads)
      const wasResolved = locked.status === 'resolved'
      if (wasResolved) await appendEvent(tx, locked.id, 'reopened', '发起人追加了回复，工单已重新打开')

      const nextEpoch = locked.buyerMessageEpoch + 1
      let receptionUpdate: Prisma.SupportTicketUncheckedUpdateInput = {}
      if (locked.channel === 'merchant') {
        if (wasResolved) {
          // A3: resolved reopen forces waiting_human and NEVER triggers AI.
          receptionUpdate = {
            receptionStatus: 'waiting_human',
            claimedByUserId: null,
            claimedAt: null,
            claimExpiresAt: null,
            latestBuyerMessageId: message.id,
            buyerMessageEpoch: nextEpoch,
          }
        } else if (locked.receptionStatus === 'human_active') {
          const idleTimeoutMin = await getSystemConfigValue('csReceptionIdleTimeoutMin', tx)
          receptionUpdate = {
            claimExpiresAt: locked.claimExpiresAt ?? new Date(now.getTime() + idleTimeoutMin * 60_000),
            latestBuyerMessageId: message.id,
            buyerMessageEpoch: nextEpoch,
          }
        } else {
          receptionUpdate = {
            latestBuyerMessageId: message.id,
            buyerMessageEpoch: nextEpoch,
          }
        }
      }

      const updated = await tx.supportTicket.update({
        where: { id: locked.id },
        data: { ...touchData(now), status: 'open', resolvedAt: null, ...receptionUpdate },
      })

      if (locked.channel === 'merchant') {
        if (wasResolved) {
          await supersedeActiveTasksInTx(tx, 'after_sales', locked.id, 'superseded_by_reopen', now)
        } else if (updated.receptionStatus === 'unclaimed' || updated.receptionStatus === 'ai_replied') {
          await maybeEnqueueAfterSalesAiTaskInTx(tx, {
            ticket: updated,
            triggerMessageId: message.id,
            buyerMessageEpoch: nextEpoch,
            aiDisclosureVersion: disclosureVersion,
            hasAttachments: uploads.length > 0,
            isFollowUp: true,
            now,
          })
        }
      }

      if (locked.channel === 'merchant')
        await notifyMerchantSide(tx, locked, 'support.requester_replied_merchant', message.id, {
          actorUserId: userId,
          preferClaimant: true,
        })
      else if (locked.assigneeUserId)
        await notifySupport(tx, locked, 'support.requester_replied_admin', { userId: locked.assigneeUserId, role: 'admin' }, message.id)
      await emitSupportTicketCsSyncInTx(tx, updated, 'support_requester_reply')
    })
    await discardUnrecorded(uploads)
  } catch (err) {
    await discardUploads(uploads)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw idempotencyReused()
    throw err
  }
  return getMyTicket(userId, ticketNo)
}

const APPEAL_FINAL = '申诉结果为终审，不能再追加或撤回'

/** A ban appeal is final once resolved: no reopening, and a bounded number of supplements. */
async function assertAppealSupplement(tx: Tx, ticket: SupportTicket, userId: number) {
  assertStatus(ticket, ['open', 'waiting_requester'], APPEAL_FINAL)
  const sent = await tx.supportTicketMessage.count({ where: { ticketId: ticket.id, authorUserId: userId, kind: 'message' } })
  // The first message is the appeal itself.
  if (sent - 1 >= MAX_APPEAL_SUPPLEMENTS) throw conflict(`每个申诉最多补充 ${MAX_APPEAL_SUPPLEMENTS} 条`)
}

async function closeByRequester(userId: number, ticketNo: string, mode: 'confirm' | 'withdraw') {
  const ticket = await ownedTicket(prisma, userId, ticketNo)
  await prisma.$transaction(async (tx) => {
    const locked = await lockTicket(tx, ticket.id)
    if (mode === 'confirm') assertStatus(locked, ['resolved'], '只有已解决的工单可以确认')
    else if (locked.category === BAN_APPEAL_CATEGORY) assertStatus(locked, ['open', 'waiting_requester'], APPEAL_FINAL)
    else assertStatus(locked, ['open', 'waiting_requester', 'resolved'], '当前状态不能撤回')
    const now = new Date()
    await appendEvent(
      tx,
      locked.id,
      mode === 'confirm' ? 'closed_confirmed' : 'closed_withdrawn',
      mode === 'confirm' ? '发起人确认问题已解决，工单已关闭' : '发起人撤回了工单',
    )
    await tx.supportTicket.update({
      where: { id: locked.id },
      data: {
        ...touchData(now),
        status: 'closed',
        closedAt: now,
        closeReason: mode === 'confirm' ? 'requester_confirmed' : 'requester_withdrawn',
        receptionStatus: locked.receptionStatus === 'human_active' ? 'waiting_human' : locked.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        clarifyConsecutive: 0,
      },
    })
    await supersedeActiveTasksInTx(tx, 'after_sales', locked.id, 'superseded_by_close', now)
    await emitSupportTicketCsSyncInTx(tx, locked, 'support_closed')
  })
  return getMyTicket(userId, ticketNo)
}

export const confirmResolved = (userId: number, ticketNo: string) => closeByRequester(userId, ticketNo, 'confirm')
export const withdrawTicket = (userId: number, ticketNo: string) => closeByRequester(userId, ticketNo, 'withdraw')

export async function findRequesterAttachment(userId: number, ticketNo: string, attachmentId: number) {
  const attachment = await prisma.supportTicketAttachment.findFirst({
    where: {
      id: attachmentId,
      ticket: { ticketNo, requesterUserId: userId },
      message: { visibility: 'public' },
    },
    include: { storedObject: { select: { providerConfigId: true } } },
  })
  if (!attachment) throw notFound('附件不存在')
  return attachment
}
