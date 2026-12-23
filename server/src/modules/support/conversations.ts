import type { SupportTicket } from '@prisma/client'
import { businessNumber } from '../../lib/businessNumber.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { badRequest, conflict, HttpError, notFound } from '../../lib/httpError.js'
import { csSupportEventsTotal } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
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
import { merchantMemberIds, notifyMerchantSide } from './merchantMembers.js'
import { CONVERSATION_WINDOW_MS, FIRST_RESPONSE_MS, MAX_OPEN_CONVERSATIONS } from './schema.js'
import { getMyTicket } from './tickets.js'

type CreateConversationInput = { orderId: number; category: string; body: string; aiDisclosureVersion?: string }

export async function findOpenConversation(userId: number, orderId: number) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, userId: true, merchantId: true },
  })
  // Anti-enumeration (B1): validate order ownership BEFORE reading any shop AI config or ticket state.
  if (!order || order.userId !== userId) {
    throw notFound('订单不存在')
  }
  const ticket = await prisma.supportTicket.findFirst({
    where: { requesterUserId: userId, orderId, channel: 'merchant', status: { not: 'closed' } },
    select: { ticketNo: true },
  })
  if (order.merchantId === null) {
    return {
      ticketNo: ticket?.ticketNo ?? null,
      aiEnabled: false,
      aiDisclosureVersion: null,
      serviceHoursText: null,
    }
  }
  const aiContext = await readAfterSalesAiReadContext(prisma, order.merchantId)
  return {
    ticketNo: ticket?.ticketNo ?? null,
    aiEnabled: aiContext.aiEnabled,
    aiDisclosureVersion: aiContext.aiDisclosureVersion,
    serviceHoursText: aiContext.serviceHoursText,
  }
}

function existingConversation(ticketNo: string) {
  return new HttpError(409, 'CONFLICT', '该订单已有进行中的会话', [{ field: 'ticketNo', message: ticketNo }])
}

/** Only the buyer's own merchant orders, and not long after they ended. */
async function conversationOrder(userId: number, orderId: number) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, userId: true, merchantId: true, status: true, orderNo: true },
  })
  if (!order || order.userId !== userId) throw notFound('订单不存在')
  if (order.merchantId === null) throw conflict('平台自营订单请使用“联系平台”')
  if (order.status === 'closed' || order.status === 'refunded') {
    const ended = await prisma.orderStatusEvent.findFirst({
      where: { orderId, toStatus: order.status },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    if (ended && ended.createdAt.getTime() + CONVERSATION_WINDOW_MS < Date.now())
      throw conflict('订单结束已超过 30 天，如有问题请联系平台')
  }
  return { ...order, merchantId: order.merchantId }
}

export async function createConversation(userId: number, input: CreateConversationInput, images: ValidImage[], requestKey: string) {
  if (input.body.length === 0 && images.length === 0) {
    throw badRequest('内容或附件至少填写一项')
  }
  const disclosureVersion = normalizeSupportAiDisclosureVersion(input.aiDisclosureVersion)
  const order = await conversationOrder(userId, input.orderId)
  const hash = contentHash({
    channel: 'merchant',
    orderId: input.orderId,
    category: input.category,
    body: input.body,
    ...(disclosureVersion ? { aiDisclosureVersion: disclosureVersion } : {}),
    images: images.map((i) => i.sha256),
  })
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
      // Same per-requester lock as other tickets; the partial unique index is the backstop.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support-requester:${userId}`}, 0))`
      const raced = await tx.supportTicket.findUnique({
        where: { requesterUserId_requestKey: { requesterUserId: userId, requestKey } },
      })
      if (raced) {
        if (raced.requestHash !== hash) throw idempotencyReused()
        return raced.ticketNo
      }
      // Same lock order as the order flows (Order → SupportTicket). FOR SHARE conflicts with
      // their row update, so an order event either commits first (seen below) or sees this ticket.
      const [orderState] = await tx.$queryRaw<Array<{ disputeEscalatedAt: Date | null }>>`
        SELECT "disputeEscalatedAt" FROM "Order" WHERE "id" = ${order.id} FOR SHARE`
      const open = await tx.supportTicket.findFirst({
        where: { requesterUserId: userId, orderId: order.id, channel: 'merchant', status: { not: 'closed' } },
        select: { ticketNo: true },
      })
      if (open) throw existingConversation(open.ticketNo)
      const count = await tx.supportTicket.count({ where: { requesterUserId: userId, channel: 'merchant', status: { not: 'closed' } } })
      if (count >= MAX_OPEN_CONVERSATIONS) throw conflict(`最多同时保留 ${MAX_OPEN_CONVERSATIONS} 个进行中的订单会话`)
      // M-02 Option A: post-lock authoritative DB clock written explicitly to SupportTicketMessage.createdAt.
      const now = await readDbClockTimestamp(tx)
      const ticket = await tx.supportTicket.create({
        data: {
          ticketNo: businessNumber('MNTK', now),
          channel: 'merchant',
          requesterUserId: userId,
          requesterRole: 'user',
          merchantId: order.merchantId,
          orderId: order.id,
          category: input.category,
          subject: `订单 ${order.orderNo ?? `#${order.id}`}`,
          firstResponseDueAt: new Date(now.getTime() + FIRST_RESPONSE_MS),
          lastActivityAt: now,
          lastVisibleActivityAt: now,
          createdAt: now,
          receptionStatus: 'unclaimed',
          buyerMessageEpoch: 1,
          requestKey,
          requestHash: hash,
          // A dispute already before the platform brings the platform in from the start.
          ...(orderState?.disputeEscalatedAt ? { escalatedAt: now, escalatedByRole: 'system' } : {}),
        },
      })
      const message = await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorUserId: userId,
          authorRole: 'user',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: input.body,
          aiDisclosureVersion: disclosureVersion,
          createdAt: now,
        },
      })
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: { latestBuyerMessageId: message.id },
      })
      await recordAttachments(tx, ticket.id, message.id, uploads)
      if (orderState?.disputeEscalatedAt)
        await appendEvent(tx, ticket.id, 'order_dispute_escalated', '订单争议已在平台裁决中，平台已介入本会话', 'public', now)
      const aiOutcome = await maybeEnqueueAfterSalesAiTaskInTx(tx, {
        ticket,
        triggerMessageId: message.id,
        buyerMessageEpoch: 1,
        aiDisclosureVersion: disclosureVersion,
        hasAttachments: uploads.length > 0,
        hasTextBody: input.body.length > 0,
        isFollowUp: false,
        now,
      })
      if (aiOutcome.attachmentHandoffEventId !== null) {
        await notifyMerchantSide(
          tx,
          ticket,
          'support.ai_handoff_merchant',
          aiOutcome.attachmentHandoffEventId,
          { everyone: true },
        )
      }
      await notifyMerchantSide(tx, ticket, 'support.conversation_created_merchant', message.id, { everyone: true })
      await emitSupportTicketCsSyncInTx(tx, ticket, 'support_conversation_created')
      return ticket.ticketNo
    })
  } catch (err) {
    await discardUploadsOnPreCommitError(uploads, err)
    throw err
  }
  await discardUnrecorded(uploads)
  return getMyTicket(userId, ticketNo)
}

/**
 * Platform involvement is one-way and changes nothing on the order. Buyers wait
 * for the merchant's first reply or the 24-hour response window; members may ask at any time.
 */
export async function escalateInTx(tx: Tx, ticket: SupportTicket, by: { role: 'user' | 'merchant'; userId: number }) {
  if (ticket.channel !== 'merchant') throw conflict('只有订单会话可以申请平台介入')
  assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能申请平台介入')
  if (ticket.escalatedAt) throw conflict('已申请平台介入')
  const now = new Date()
  if (by.role === 'user' && !ticket.firstRespondedAt && ticket.firstResponseDueAt > now) {
    throw conflict('商家尚未回复，会话创建 24 小时后才能申请平台介入')
  }
  const event = await appendEvent(
    tx,
    ticket.id,
    'escalated',
    by.role === 'user' ? '买家已申请平台介入' : '商家已申请平台介入',
    'public',
    now,
  )
  const updated = await tx.supportTicket.update({
    where: { id: ticket.id },
    data: { ...touchVisibleData(now), escalatedAt: now, escalatedByRole: by.role },
  })
  await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_escalation', now)
  if (by.role !== 'user')
    await notifySupport(tx, ticket, 'support.escalated_requester', { userId: ticket.requesterUserId, role: 'user' }, event.id)
  const owner = (await merchantMemberIds(tx, ticket.merchantId!))[0]
  for (const userId of new Set([owner, ticket.assigneeUserId])) {
    if (userId && userId !== by.userId) await notifySupport(tx, ticket, 'support.escalated_merchant', { userId, role: 'merchant' }, event.id)
  }
  await emitSupportTicketCsSyncInTx(tx, updated, 'support_escalated')
  return updated
}

export async function escalateAsRequester(userId: number, ticketNo: string) {
  const ticket = await prisma.supportTicket.findFirst({ where: { ticketNo, requesterUserId: userId }, select: { id: true } })
  if (!ticket) throw notFound('工单不存在')
  await prisma.$transaction(async (tx) => escalateInTx(tx, await lockTicket(tx, ticket.id), { role: 'user', userId }))
  return getMyTicket(userId, ticketNo)
}

/**
 * Buyer one-click handoff to human on an after-sales merchant conversation (E3).
 * Lock order: 5 (SupportTicket FOR UPDATE) -> 8 (CustomerServiceAiTask FOR UPDATE).
 * NEVER kicks `human_active`; NEVER alters `status`, `firstRespondedAt`,
 * `firstResponseDueAt`, `escalatedAt`, or `platformRespondedAt`.
 */
export async function handoffAsRequester(userId: number, ticketNo: string) {
  const ticket = await prisma.supportTicket.findFirst({
    where: { ticketNo, requesterUserId: userId },
    select: { id: true },
  })
  if (!ticket) throw notFound('工单不存在')

  const handoffApplied = await prisma.$transaction(async (tx) => {
    const locked = await lockTicket(tx, ticket.id)
    if (locked.channel !== 'merchant') throw conflict('只有商家订单会话支持转人工客服')
    if (locked.status === 'closed') throw conflict('会话已关闭，无法转人工客服')
    const now = new Date()

    await supersedeActiveTasksInTx(tx, 'after_sales', locked.id, 'superseded_by_buyer_handoff', now)

    if (locked.receptionStatus === 'human_active' || locked.receptionStatus === 'waiting_human') {
      return false
    }

    await tx.supportTicket.update({
      where: { id: locked.id },
      data: {
        ...touchVisibleData(now),
        receptionStatus: 'waiting_human',
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
      },
    })
    const event = await appendEvent(tx, locked.id, 'buyer_requested_human', '买家已申请转人工客服接待', 'public', now)
    await notifyMerchantSide(tx, locked, 'support.buyer_handoff_merchant', event.id, {
      actorUserId: userId,
      everyone: true,
    })
    await emitSupportTicketCsSyncInTx(tx, locked, 'support_buyer_handoff')
    csSupportEventsTotal.inc({ event: 'buyer_handoff', outcome: 'applied' })
    return true
  })

  const detail = await getMyTicket(userId, ticketNo)
  return { ...detail, handoffApplied }
}
