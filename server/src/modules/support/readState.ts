import type { Prisma } from '@prisma/client'
import {
  countPreSalesUnreadByConversationIds,
  countSupportUnreadByTicketIds,
  getPublicReceiptMessageId,
  upsertPublicReceiptMonotonic,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import {
  buildDutyTenureKey,
  evaluateAfterSalesAccess,
  isValidPublicReceiptEpoch,
} from '../../lib/csAccessPolicy.js'
import {
  lockAccountGovernanceSharedAsc,
  lockCsReadReceiptsConfigShared,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  lockSupportTicketShared,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { conversationClaimRequired, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import {
  emitCsSyncInTx,
  publishCsSyncBestEffort,
  recordCsSyncMetrics,
  type PendingCsSyncMetric,
} from '../../lib/realtimeCsSync.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { readPeriodGroupLogicalStatesBatch } from '../customerServiceBilling/index.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
import { readMerchantCsConfig } from '../merchantCustomerService/index.js'
import { assertActiveMerchantMemberReadInTx, type MerchantMember } from './merchantMembers.js'
import { afterSalesDiscoverableWhere } from './merchantTickets.js'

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
  requestedPublicReceiptEpoch?: string,
) {
  const pointer = await prisma.supportTicket.findFirst({
    where: {
      ticketNo,
      merchantId: member.merchantId,
      channel: 'merchant',
      requesterUserId: { not: member.userId },
    },
    select: { id: true },
  })
  if (!pointer) throw notFound('会话不存在')

  const { result, pendingMetrics } = await prisma.$transaction(async (tx) => {
    const metrics: PendingCsSyncMetric[] = []
    // Canonical shared locks (Slot 2 -> 3 -> 3.5 -> 4 -> 5 SH -> 6 SH) linearize against kill-switch,
    // shared-read toggle, staff revocation, ban, and concurrent claim/takeover/assign without blocking
    // concurrent authorized readers.
    await lockCsReadReceiptsConfigShared(tx)
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockSupportTicketShared(tx, pointer.id)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })

    const ticket = await tx.supportTicket.findUnique({
      where: { id: pointer.id },
      select: {
        id: true,
        channel: true,
        merchantId: true,
        requesterUserId: true,
        status: true,
        escalatedAt: true,
        assigneeUserId: true,
        assigneeStaffId: true,
        assignmentEpoch: true,
        receptionStatus: true,
        claimedByUserId: true,
        lastHandledByUserId: true,
        lastHandledStaffId: true,
        claimEpoch: true,
      },
    })
    if (
      !ticket
      || ticket.merchantId !== actor.merchantId
      || ticket.channel !== 'merchant'
      || ticket.requesterUserId === actor.userId
    ) {
      throw notFound('会话不存在')
    }

    const access = evaluateAfterSalesAccess(actor, ticket, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
    })
    // Step 3 & Step 4: strict-mode anti-enumeration and claim-before-read gate
    if (!access.canDiscover) throw notFound('会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该售后会话后再标记已读')
    }

    const dbNow = await readDbClockTimestamp(tx)
    const latestVisible = await tx.supportTicketMessage.findFirst({
      where: { ticketId: ticket.id, visibility: { in: ['public', 'merchant_internal'] } },
      orderBy: { id: 'desc' },
      select: { id: true },
    })
    const clamped = Math.min(requestedLastReadMessageId, latestVisible?.id ?? 0)
    const saved = await upsertReadCursorMonotonic(tx, {
      principalUserId: actor.userId,
      participantRole: 'merchant',
      conversationType: 'support',
      conversationId: ticket.id,
      clampedLastReadMessageId: clamped,
      now: dbNow,
    })

    const receiptsEnabled = (await getSystemConfigValue('csReadReceiptsEnabled', tx)) === 1
    let publicReceiptMessageId: number | null = null
    let publicReceiptAdvanced = false

    // Bystander viewing NEVER advances public read receipts (returns null, 0 buyer sync).
    // Advancing public receipts ALSO requires non-empty exact-matching `publicReceiptEpoch` (R3-P1-01/02).
    if (receiptsEnabled && access.canEmitPublicReceipt) {
      if (
        requestedPublicReceiptMessageId !== undefined
        && requestedPublicReceiptMessageId <= saved.lastReadMessageId
      ) {
        if (isValidPublicReceiptEpoch(requestedPublicReceiptEpoch, access.publicReceiptEpoch)) {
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
          // Missing, empty, or stale epoch: personal cursor still updated, public receipt strictly rejected as null.
          publicReceiptMessageId = null
        }
      } else {
        // When caller did not request a public receipt update, return null rather than echoing historical watermark.
        publicReceiptMessageId = null
      }
    }

    if (saved.advanced) {
      await emitCsSyncInTx(tx, actor.userId, 'merchant', 'read_cursor', { deferMetrics: metrics })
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

  // Record metrics strictly after transaction commit so rollbacks never inflate counters.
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
 * Shared Prisma filter matching `evaluatePreSalesAccess(...).canDiscover` for unread summary
 * (keeps `support` acyclic — never imports `preSales`).
 */
function preSalesDiscoverableWhereForSummary(
  member: Pick<MerchantMember, 'merchantId' | 'userId' | 'memberRole' | 'staffId'>,
  sharedReadEnabled: boolean,
  logicallyClosedGroupIds: readonly number[],
): Prisma.PreSalesConversationWhereInput {
  const base: Prisma.PreSalesConversationWhereInput = {
    merchantId: member.merchantId,
    buyerUserId: { not: member.userId },
  }
  if (member.memberRole === 'owner' || sharedReadEnabled) {
    return base
  }
  const staffBranches: Prisma.PreSalesConversationWhereInput[] = [
    { receptionStatus: 'human_active', claimedByUserId: member.userId },
    {
      status: { in: ['open', 'grace'] },
      ...(logicallyClosedGroupIds.length > 0
        ? { servicePeriodGroupId: { notIn: [...logicallyClosedGroupIds] } }
        : {}),
      OR: [{ receptionStatus: { not: 'human_active' } }, { claimedByUserId: null }],
    },
  ]
  if (member.staffId !== null) {
    staffBranches.push({
      OR: [
        { status: 'closed' },
        ...(logicallyClosedGroupIds.length > 0
          ? [{ servicePeriodGroupId: { in: [...logicallyClosedGroupIds] } }]
          : []),
      ],
      lastHandledByUserId: member.userId,
      lastHandledStaffId: member.staffId,
    })
  }
  return { AND: [base, { OR: staffBranches }] }
}

/**
 * Merchant member unread summary strictly linearized with revocation / shared-read toggle (Slot 3.5 SH)
 * and aligned with `canDiscover` (including pre-sales logical grace expiry) across both channels.
 */
export async function getMerchantUnreadSummary(member: MerchantMember) {
  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    const [csConfig, dbNow, candidateGroups] = await Promise.all([
      readMerchantCsConfig(tx, member.merchantId, { lockShare: true }),
      readDbClockTimestamp(tx),
      tx.customerServicePeriodGroup.findMany({
        where: { merchantId: actor.merchantId },
        select: { id: true },
      }),
    ])

    let logicallyClosedGroupIds: number[] = []
    if (candidateGroups.length > 0) {
      const logicalMap = await readPeriodGroupLogicalStatesBatch(
        tx,
        candidateGroups.map((g) => g.id),
        dbNow,
      )
      logicallyClosedGroupIds = [...logicalMap.entries()]
        .filter(([, state]) => state.logicalStatus === 'closed')
        .map(([groupId]) => groupId)
    }

    const preSalesDiscoverable = preSalesDiscoverableWhereForSummary(
      actor,
      csConfig.staffSharedReadEnabled,
      logicallyClosedGroupIds,
    )
    const afterSalesDiscoverable = afterSalesDiscoverableWhere(actor, csConfig.staffSharedReadEnabled)
    const notLogicallyClosedWhere: Prisma.PreSalesConversationWhereInput =
      logicallyClosedGroupIds.length > 0
        ? { servicePeriodGroupId: { notIn: logicallyClosedGroupIds } }
        : {}

    const [preSalesRows, ticketRows, preSalesWaitingHuman, afterSalesWaitingHuman] = await Promise.all([
      tx.preSalesConversation.findMany({
        where: preSalesDiscoverable,
        select: { id: true },
      }),
      tx.supportTicket.findMany({
        where: afterSalesDiscoverable,
        select: { id: true },
      }),
      tx.preSalesConversation.count({
        where: {
          AND: [
            preSalesDiscoverable,
            {
              status: { in: ['open', 'grace'] },
              ...notLogicallyClosedWhere,
              receptionStatus: 'waiting_human',
            },
          ],
        },
      }),
      tx.supportTicket.count({
        where: {
          AND: [
            afterSalesDiscoverable,
            {
              status: { in: ['open', 'waiting_requester'] },
              receptionStatus: 'waiting_human',
            },
          ],
        },
      }),
    ])

    const [preSalesMap, supportMap] = await Promise.all([
      countPreSalesUnreadByConversationIds(tx, actor.userId, 'merchant', preSalesRows.map((r) => r.id)),
      countSupportUnreadByTicketIds(tx, actor.userId, 'merchant', ticketRows.map((r) => r.id)),
    ])

    let preSalesUnread = 0
    for (const count of preSalesMap.values()) preSalesUnread += count

    let afterSalesUnread = 0
    for (const count of supportMap.values()) afterSalesUnread += count

    return {
      merchantId: actor.merchantId,
      dutyTenureKey: buildDutyTenureKey(actor),
      preSalesUnread,
      afterSalesUnread,
      totalUnread: preSalesUnread + afterSalesUnread,
      preSalesWaitingHuman,
      afterSalesWaitingHuman,
      totalWaitingHuman: preSalesWaitingHuman + afterSalesWaitingHuman,
    }
  })
}
