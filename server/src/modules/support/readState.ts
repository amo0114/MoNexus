import {
  countPreSalesUnreadByConversationIds,
  countSupportUnreadByTicketIds,
  getPublicReceiptMessageId,
  upsertPublicReceiptMonotonic,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import {
  lockAccountGovernanceSharedAsc,
  lockCsReadReceiptsConfigShared,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import {
  emitCsSyncInTx,
  publishCsSyncBestEffort,
  recordCsSyncMetrics,
  type PendingCsSyncMetric,
} from '../../lib/realtimeCsSync.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
import { assertActiveMerchantMemberReadInTx, type MerchantMember } from './merchantMembers.js'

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
  if (saved.advanced) {
    await publishCsSyncBestEffort(userId, 'buyer', 'read_cursor')
  }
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
  requestedPublicReceiptMessageId?: number,
) {
  const { result, pendingMetrics } = await prisma.$transaction(async (tx) => {
    const metrics: PendingCsSyncMetric[] = []
    // Canonical shared locks (Slot 2 -> 3 -> 3.5 -> 4) serialize against kill-switch toggles
    // and concurrent staff revocation / ban without blocking concurrent readers.
    await lockCsReadReceiptsConfigShared(tx)
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    await assertActiveMerchantMemberReadInTx(tx, member)

    const ticket = await tx.supportTicket.findFirst({
      where: {
        ticketNo,
        merchantId: member.merchantId,
        channel: 'merchant',
        requesterUserId: { not: member.userId },
      },
      select: { id: true, requesterUserId: true },
    })
    if (!ticket) throw notFound('会话不存在')

    const dbNow = await readDbClockTimestamp(tx)
    const latestVisible = await tx.supportTicketMessage.findFirst({
      where: { ticketId: ticket.id, visibility: { in: ['public', 'merchant_internal'] } },
      orderBy: { id: 'desc' },
      select: { id: true },
    })
    const clamped = Math.min(requestedLastReadMessageId, latestVisible?.id ?? 0)
    const saved = await upsertReadCursorMonotonic(tx, {
      principalUserId: member.userId,
      participantRole: 'merchant',
      conversationType: 'support',
      conversationId: ticket.id,
      clampedLastReadMessageId: clamped,
      now: dbNow,
    })

    const receiptsEnabled = (await getSystemConfigValue('csReadReceiptsEnabled', tx)) === 1
    let publicReceiptMessageId: number | null = null
    let publicReceiptAdvanced = false

    if (receiptsEnabled) {
      if (
        requestedPublicReceiptMessageId !== undefined
        && requestedPublicReceiptMessageId <= saved.lastReadMessageId
      ) {
        // Exact target match only (never clamp to latest): must be a post-cutoff requester human public message.
        const eligibleTarget = await tx.supportTicketMessage.findFirst({
          where: {
            id: requestedPublicReceiptMessageId,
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
        if (eligibleTarget) {
          const receipt = await upsertPublicReceiptMonotonic(tx, {
            conversationType: 'support',
            conversationId: ticket.id,
            targetMessageId: eligibleTarget.id,
            now: dbNow,
          })
          publicReceiptMessageId = receipt.lastViewedPublicMessageId > 0 ? receipt.lastViewedPublicMessageId : null
          publicReceiptAdvanced = receipt.advanced
        } else {
          publicReceiptMessageId = await getPublicReceiptMessageId(tx, 'support', ticket.id)
        }
      } else {
        publicReceiptMessageId = await getPublicReceiptMessageId(tx, 'support', ticket.id)
      }
    }

    if (saved.advanced) {
      await emitCsSyncInTx(tx, member.userId, 'merchant', 'read_cursor', { deferMetrics: metrics })
    }
    if (publicReceiptAdvanced) {
      await emitCsSyncInTx(tx, ticket.requesterUserId, 'buyer', 'read_receipt', { deferMetrics: metrics })
    }

    return {
      result: {
        ticketNo,
        lastReadMessageId: saved.lastReadMessageId,
        lastReadAt: saved.lastReadAt.toISOString(),
        publicReceiptMessageId,
      },
      pendingMetrics: metrics,
    }
  })

  // Record metrics strictly after transaction commit so rollbacks never inflate counters (P2-01).
  recordCsSyncMetrics(pendingMetrics)
  return result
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
  if (saved.advanced) {
    await publishCsSyncBestEffort(adminId, 'admin', 'read_cursor')
  }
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
