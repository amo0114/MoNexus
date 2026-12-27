import { Prisma, type SupportTicket } from '@prisma/client'
import { businessNumber } from '../../lib/businessNumber.js'
import {
  loadSupportRequesterListSummariesBatch,
  type ConversationListSummary,
  type SupportLastMessagePreview,
} from '../../lib/conversationListSummaries.js'
import {
  countSupportUnreadByTicketIds,
  getPublicReceiptMessageId,
  type PeerReadReceipt,
} from '../../lib/conversationReadState.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { readBuyerShopCsStatus } from '../../lib/csPresenceSync.js'
import { badRequest, conflict, forbidden, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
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
  contentHash,
  emitSupportTicketCsSyncInTx,
  idempotencyReused,
  lockTicket,
  maybeEnqueueAfterSalesAiTaskInTx,
  normalizeSupportAiDisclosureVersion,
  notifySupport,
  readAfterSalesAiReadContext,
  touchVisibleData,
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
  const txForConfig = db === prisma ? undefined : (db as Tx)
  // Internal notes are excluded by the query itself, never filtered after loading.
  const [messages, unreadMap, aiContext, receiptsEnabled] = await Promise.all([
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
    ticket.channel === 'merchant' && ticket.merchantId != null
      ? readAfterSalesAiReadContext(db, ticket.merchantId)
      : Promise.resolve(null),
    ticket.channel === 'merchant'
      ? getSystemConfigValue('csReadReceiptsEnabled', txForConfig)
      : Promise.resolve(0),
  ])

  let peerReadReceipt: PeerReadReceipt | null = null
  if (ticket.channel === 'merchant' && receiptsEnabled === 1) {
    const receiptMessageId = await getPublicReceiptMessageId(db, 'support', ticket.id)
    if (receiptMessageId !== null) {
      // Defense-in-depth read check: stored watermark must point to an eligible post-cutoff buyer human public message.
      const verified = await db.supportTicketMessage.findFirst({
        where: {
          id: receiptMessageId,
          ticketId: ticket.id,
          kind: 'message',
          visibility: 'public',
          authorRole: 'user',
          senderType: 'human',
          authorUserId: ticket.requesterUserId,
          createdAt: { gte: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT },
        },
        select: { id: true },
      })
      if (verified) {
        peerReadReceipt = { lastReadMessageId: verified.id }
      }
    }
  }

  const ticketAiEnabled = Boolean(
    aiContext?.aiEnabled
    && ticket.channel === 'merchant'
    && ticket.status === 'open'
    && ticket.escalatedAt == null,
  )
  const shopCsStatus =
    db === prisma && ticket.channel === 'merchant' && ticket.merchantId != null
      ? await readBuyerShopCsStatus(ticket.merchantId)
      : undefined

  return serializeRequesterTicket(ticket, messages, {
    unreadCount: unreadMap.get(ticket.id) ?? 0,
    aiEnabled: ticketAiEnabled,
    aiDisclosureVersion: ticketAiEnabled ? aiContext?.aiDisclosureVersion ?? null : null,
    serviceHoursText: ticket.channel === 'merchant' ? aiContext?.serviceHoursText ?? null : null,
    peerReadReceipt,
    ...(shopCsStatus !== undefined ? { shopCsStatus } : {}),
  })
}

export async function listMyTickets(userId: number, query: { status: 'active' | 'closed' | 'all'; page?: number; pageSize?: number }) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const where: Prisma.SupportTicketWhereInput = {
    requesterUserId: userId,
    ...(query.status === 'active' ? { status: { not: 'closed' } } : query.status === 'closed' ? { status: 'closed' } : {}),
  }
  // P1-02: execute ticket rows, total, unread counts, summaries, and receipt lookups inside one
  // REPEATABLE READ snapshot so concurrent merchant/admin replies never produce torn status/message/unread state.
  const { items, total, unreadMap, summaryMap } = await prisma.$transaction(
    async (tx) => {
      const [items, total, receiptsEnabled] = await Promise.all([
        tx.supportTicket.findMany({
          where,
          include: ORDER_SUMMARY,
          orderBy: [{ lastVisibleActivityAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.supportTicket.count({ where }),
        getSystemConfigValue('csReadReceiptsEnabled', tx),
      ])
      if (items.length === 0) {
        return {
          items,
          total,
          unreadMap: new Map<number, number>(),
          summaryMap: new Map<number, ConversationListSummary<SupportLastMessagePreview>>(),
        }
      }
      const [unreadMap, summaryMap] = await Promise.all([
        countSupportUnreadByTicketIds(tx, userId, 'buyer', items.map((t) => t.id)),
        loadSupportRequesterListSummariesBatch(tx, {
          tickets: items,
          receiptsEnabled: receiptsEnabled === 1,
          receiptEffectiveAt: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
        }),
      ])
      return { items, total, unreadMap, summaryMap }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )
  return {
    items: items.map((t) => {
      const summary = summaryMap.get(t.id)
      return serializeRequesterListItem(t, {
        unreadCount: unreadMap.get(t.id) ?? 0,
        lastMessage: summary?.lastMessage ?? null,
        readByCounterparty: summary?.readByCounterparty ?? null,
      })
    }),
    total,
    page,
    pageSize,
  }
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
  let ticketNo: string
  try {
    ticketNo = await prisma.$transaction(async (tx) => {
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
          lastVisibleActivityAt: now,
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
          createdAt: now,
        },
      })
      await recordAttachments(tx, ticket.id, message.id, uploads)
      await emitSupportTicketCsSyncInTx(tx, ticket, 'support_ticket_created')
      return ticket.ticketNo
    })
  } catch (err) {
    await discardUploadsOnPreCommitError(uploads, err)
    throw err
  }
  await discardUnrecorded(uploads)
  return getMyTicket(userId, ticketNo)
}

export { discardUnrecorded }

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
  if (ticket.channel === 'merchant') {
    if (body.length === 0 && images.length === 0) {
      throw badRequest('内容或附件至少填写一项')
    }
  } else if (body.length === 0) {
    throw badRequest('内容不能为空')
  }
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
      // P1-07: acquire per-requester advisory lock (Slot 0, strictly BEFORE Order Slot 1 & Ticket Slot 5,
      // matching `conversations.ts:90` and `tickets.ts:134`) so concurrent after-sales replies across
      // different orders/tickets serialize the per-minute AI rate-limit check cleanly without deadlocks.
      if (ticket.channel === 'merchant') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support-requester:${userId}`}, 0))`
      }
      // P1-04: acquire Order FOR SHARE (Slot 1) BEFORE SupportTicket FOR UPDATE (Slot 5)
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
      // M-02 Option A: post-lock authoritative DB clock written explicitly to SupportTicketMessage.createdAt.
      const now = await readDbClockTimestamp(tx)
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
          createdAt: now,
        },
      })
      await recordAttachments(tx, locked.id, message.id, uploads)
      const wasResolved = locked.status === 'resolved'
      if (wasResolved) await appendEvent(tx, locked.id, 'reopened', '发起人追加了回复，工单已重新打开', 'public', now)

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
            lastHandledByUserId: null,
            lastHandledStaffId: null,
            claimEpoch: { increment: 1 },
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
        data: { ...touchVisibleData(now), status: 'open', resolvedAt: null, ...receptionUpdate },
      })

      let attachmentHandoffEventId: number | null = null
      if (locked.channel === 'merchant') {
        if (wasResolved) {
          await supersedeActiveTasksInTx(tx, 'after_sales', locked.id, 'superseded_by_reopen', now)
        } else if (updated.receptionStatus === 'unclaimed' || updated.receptionStatus === 'ai_replied') {
          const aiOutcome = await maybeEnqueueAfterSalesAiTaskInTx(tx, {
            ticket: updated,
            triggerMessageId: message.id,
            buyerMessageEpoch: nextEpoch,
            aiDisclosureVersion: disclosureVersion,
            hasAttachments: uploads.length > 0,
            hasTextBody: body.length > 0,
            isFollowUp: true,
            now,
          })
          attachmentHandoffEventId = aiOutcome.attachmentHandoffEventId
        }
      }

      if (locked.channel === 'merchant') {
        if (attachmentHandoffEventId !== null) {
          await notifyMerchantSide(
            tx,
            updated,
            'support.ai_handoff_merchant',
            attachmentHandoffEventId,
            { everyone: true },
          )
        }
        await notifyMerchantSide(tx, locked, 'support.requester_replied_merchant', message.id, {
          actorUserId: userId,
          preferClaimant: true,
        })
      } else if (locked.assigneeUserId)
        await notifySupport(tx, locked, 'support.requester_replied_admin', { userId: locked.assigneeUserId, role: 'admin' }, message.id)
      await emitSupportTicketCsSyncInTx(tx, updated, 'support_requester_reply')
    })
  } catch (err) {
    await discardUploadsOnPreCommitError(uploads, err)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw idempotencyReused()
    throw err
  }
  await discardUnrecorded(uploads)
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
      'public',
      now,
    )
    await tx.supportTicket.update({
      where: { id: locked.id },
      data: {
        ...touchVisibleData(now),
        status: 'closed',
        closedAt: now,
        closeReason: mode === 'confirm' ? 'requester_confirmed' : 'requester_withdrawn',
        receptionStatus: locked.receptionStatus === 'human_active' ? 'waiting_human' : locked.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastHandledByUserId:
          locked.receptionStatus === 'human_active' && locked.claimedByUserId !== null
            ? locked.claimedByUserId
            : locked.lastHandledByUserId,
        lastHandledStaffId: locked.lastHandledStaffId,
        claimEpoch: { increment: 1 },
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
