import {
  countPreSalesUnreadByConversationIds,
  countSupportUnreadByTicketIds,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import { notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { publishCsSyncBestEffort } from '../../lib/realtimeCsSync.js'
import type { MerchantMember } from './merchantMembers.js'

export async function markRequesterTicketRead(
  userId: number,
  ticketNo: string,
  requestedLastReadMessageId: number,
) {
  const ticket = await prisma.supportTicket.findFirst({
    where: { ticketNo, requesterUserId: userId },
    select: { id: true },
  })
  if (!ticket) throw notFound('工单不存在')

  const latestVisible = await prisma.supportTicketMessage.findFirst({
    where: { ticketId: ticket.id, visibility: 'public' },
    orderBy: { id: 'desc' },
    select: { id: true },
  })
  const clamped = Math.min(requestedLastReadMessageId, latestVisible?.id ?? 0)
  const saved = await upsertReadCursorMonotonic(prisma, {
    principalUserId: userId,
    participantRole: 'buyer',
    conversationType: 'support',
    conversationId: ticket.id,
    clampedLastReadMessageId: clamped,
  })
  await publishCsSyncBestEffort(userId, 'buyer', 'read_cursor')
  return {
    ticketNo,
    lastReadMessageId: saved.lastReadMessageId,
    lastReadAt: saved.lastReadAt.toISOString(),
  }
}

export async function markMerchantTicketRead(
  member: MerchantMember,
  ticketNo: string,
  requestedLastReadMessageId: number,
) {
  const ticket = await prisma.supportTicket.findFirst({
    where: {
      ticketNo,
      merchantId: member.merchantId,
      channel: 'merchant',
      requesterUserId: { not: member.userId },
    },
    select: { id: true },
  })
  if (!ticket) throw notFound('会话不存在')

  const latestVisible = await prisma.supportTicketMessage.findFirst({
    where: { ticketId: ticket.id, visibility: { in: ['public', 'merchant_internal'] } },
    orderBy: { id: 'desc' },
    select: { id: true },
  })
  const clamped = Math.min(requestedLastReadMessageId, latestVisible?.id ?? 0)
  const saved = await upsertReadCursorMonotonic(prisma, {
    principalUserId: member.userId,
    participantRole: 'merchant',
    conversationType: 'support',
    conversationId: ticket.id,
    clampedLastReadMessageId: clamped,
  })
  await publishCsSyncBestEffort(member.userId, 'merchant', 'read_cursor')
  return {
    ticketNo,
    lastReadMessageId: saved.lastReadMessageId,
    lastReadAt: saved.lastReadAt.toISOString(),
  }
}

export async function markAdminTicketRead(
  adminId: number,
  ticketNo: string,
  requestedLastReadMessageId: number,
) {
  const ticket = await prisma.supportTicket.findUnique({
    where: { ticketNo },
    select: { id: true },
  })
  if (!ticket) throw notFound('工单不存在')

  const latestVisible = await prisma.supportTicketMessage.findFirst({
    where: { ticketId: ticket.id },
    orderBy: { id: 'desc' },
    select: { id: true },
  })
  const clamped = Math.min(requestedLastReadMessageId, latestVisible?.id ?? 0)
  const saved = await upsertReadCursorMonotonic(prisma, {
    principalUserId: adminId,
    participantRole: 'admin',
    conversationType: 'support',
    conversationId: ticket.id,
    clampedLastReadMessageId: clamped,
  })
  await publishCsSyncBestEffort(adminId, 'admin', 'read_cursor')
  return {
    ticketNo,
    lastReadMessageId: saved.lastReadMessageId,
    lastReadAt: saved.lastReadAt.toISOString(),
  }
}

/**
 * Buyer/requester site-wide unread summary across pre-sales, after-sales, and
 * platform tickets (`GET /api/support/unread-summary`, strictly AG-01 compliant).
 */
export async function getRequesterUnreadSummary(userId: number) {
  const [preSalesRows, supportRows] = await Promise.all([
    prisma.preSalesConversation.findMany({
      where: { buyerUserId: userId },
      select: { id: true },
    }),
    prisma.supportTicket.findMany({
      where: { requesterUserId: userId },
      select: { id: true, channel: true },
    }),
  ])

  const [preSalesMap, supportMap] = await Promise.all([
    countPreSalesUnreadByConversationIds(prisma, userId, 'buyer', preSalesRows.map((r) => r.id)),
    countSupportUnreadByTicketIds(prisma, userId, 'buyer', supportRows.map((r) => r.id)),
  ])

  let preSalesUnread = 0
  for (const count of preSalesMap.values()) preSalesUnread += count

  let afterSalesUnread = 0
  let platformTicketUnread = 0
  for (const row of supportRows) {
    const unread = supportMap.get(row.id) ?? 0
    if (row.channel === 'merchant') afterSalesUnread += unread
    else platformTicketUnread += unread
  }

  return {
    preSalesUnread,
    afterSalesUnread,
    platformTicketUnread,
    totalUnread: preSalesUnread + afterSalesUnread + platformTicketUnread,
  }
}

/**
 * Merchant member unread summary across shop pre-sales & after-sales conversations
 * (`GET /api/merchant-support/unread-summary`, excluding own buyer conversations, AG-01 compliant).
 */
export async function getMerchantUnreadSummary(member: MerchantMember) {
  const [preSalesRows, ticketRows] = await Promise.all([
    prisma.preSalesConversation.findMany({
      where: { merchantId: member.merchantId, buyerUserId: { not: member.userId } },
      select: { id: true },
    }),
    prisma.supportTicket.findMany({
      where: {
        merchantId: member.merchantId,
        channel: 'merchant',
        requesterUserId: { not: member.userId },
      },
      select: { id: true },
    }),
  ])

  const [preSalesMap, supportMap] = await Promise.all([
    countPreSalesUnreadByConversationIds(prisma, member.userId, 'merchant', preSalesRows.map((r) => r.id)),
    countSupportUnreadByTicketIds(prisma, member.userId, 'merchant', ticketRows.map((r) => r.id)),
  ])

  let preSalesUnread = 0
  for (const count of preSalesMap.values()) preSalesUnread += count

  let afterSalesUnread = 0
  for (const count of supportMap.values()) afterSalesUnread += count

  return {
    preSalesUnread,
    afterSalesUnread,
    totalUnread: preSalesUnread + afterSalesUnread,
  }
}
