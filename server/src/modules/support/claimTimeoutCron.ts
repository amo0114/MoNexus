import { lockPreSalesConversationForUpdate, readDbClockTimestamp } from '../../lib/csLocks.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import { csReceptionClaimTimeoutsTotal } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { merchantCapabilities } from '../merchantGovernance/accessPolicy.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import { appendEvent, emitSupportTicketCsSyncInTx, lockTicket, touchInternalData } from './core.js'
import { merchantMemberIds, notifyMerchantSide } from './merchantMembers.js'

const BATCH_SIZE = 200

/**
 * Unified claim-timeout sweep for BOTH after-sales (`SupportTicket` channel='merchant')
 * and pre-sales (`PreSalesConversation`). Releases ONLY `human_active` conversations
 * with `claimExpiresAt IS NOT NULL AND claimExpiresAt <= dbNow` back to `waiting_human`,
 * notifies other shop members, emits `cs.sync`, and NEVER triggers AI.
 */
export async function releaseExpiredReceptionClaims(nowOverride?: Date): Promise<{
  afterSalesReleased: number
  preSalesReleased: number
}> {
  const dbNow = nowOverride ?? (await readDbClockTimestamp(prisma))
  const [ticketCandidates, preSalesCandidates] = await Promise.all([
    prisma.supportTicket.findMany({
      where: {
        channel: 'merchant',
        status: { not: 'closed' },
        receptionStatus: 'human_active',
        claimExpiresAt: { not: null, lte: dbNow },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: BATCH_SIZE,
    }),
    prisma.preSalesConversation.findMany({
      where: {
        status: { not: 'closed' },
        receptionStatus: 'human_active',
        claimExpiresAt: { not: null, lte: dbNow },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: BATCH_SIZE,
    }),
  ])

  let afterSalesReleased = 0
  for (const candidate of ticketCandidates) {
    const released = await prisma.$transaction(async (tx) => {
      const ticket = await lockTicket(tx, candidate.id)
      const txNow = nowOverride ?? (await readDbClockTimestamp(tx))
      if (
        ticket.channel !== 'merchant'
        || ticket.status === 'closed'
        || ticket.receptionStatus !== 'human_active'
        || !ticket.claimExpiresAt
        || ticket.claimExpiresAt.getTime() > txNow.getTime()
      ) {
        return false
      }
      const previousClaimant = ticket.claimedByUserId
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: {
          ...touchInternalData(txNow),
          receptionStatus: 'waiting_human',
          claimedByUserId: null,
          claimedAt: null,
          claimExpiresAt: null,
          lastHandledByUserId: null,
          lastHandledStaffId: null,
          claimEpoch: { increment: 1 },
        },
      })
      const event = await appendEvent(
        tx,
        ticket.id,
        'claim_timeout_released',
        '原认领客服超时未回应，会话已自动释放回待人工队列',
        'merchant_internal',
      )
      await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_claim_timeout', txNow)
      await notifyMerchantSide(tx, ticket, 'support.claim_timeout_merchant', event.id, {
        actorUserId: previousClaimant,
        everyone: true,
      })
      await emitSupportTicketCsSyncInTx(tx, ticket, 'claim_timeout_released')
      return true
    })
    if (released) {
      afterSalesReleased += 1
      csReceptionClaimTimeoutsTotal.inc({ channel: 'after_sales' })
    }
  }

  let preSalesReleased = 0
  for (const candidate of preSalesCandidates) {
    const released = await prisma.$transaction(async (tx) => {
      await lockPreSalesConversationForUpdate(tx, candidate.id)
      const conv = await tx.preSalesConversation.findUnique({ where: { id: candidate.id } })
      const txNow = nowOverride ?? (await readDbClockTimestamp(tx))
      if (
        !conv
        || conv.status === 'closed'
        || conv.receptionStatus !== 'human_active'
        || !conv.claimExpiresAt
        || conv.claimExpiresAt.getTime() > txNow.getTime()
      ) {
        return false
      }
      const previousClaimant = conv.claimedByUserId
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
          lastActivityAt: txNow,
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
          body: '原认领客服超时未回应，售前会话已自动释放回待人工队列',
          eventCode: 'claim_timeout_released',
          createdAt: txNow,
        },
      })
      await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_claim_timeout', txNow)

      const members = await merchantMemberIds(tx, conv.merchantId)
      for (const uid of new Set(members)) {
        if (uid === previousClaimant || uid === conv.buyerUserId) continue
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
        await emitCsSyncInTx(tx, conv.buyerUserId, 'buyer', 'claim_timeout_released')
      }
      const merchant = await tx.merchant.findUnique({
        where: { id: conv.merchantId },
        select: { userId: true, status: true, user: { select: { role: true } } },
      })
      if (merchant) {
        const ownerBanned = await isAccountBanned(merchant.userId, tx)
        if (merchantCapabilities(merchant.status, ownerBanned, merchant.user.role).includes('history.read')) {
          const eligible: number[] = []
          for (const uid of new Set(members)) {
            if (uid === conv.buyerUserId) continue
            if (!(await isAccountBanned(uid, tx))) eligible.push(uid)
          }
          if (eligible.length > 0) {
            await emitCsSyncInTx(tx, eligible, 'merchant', 'claim_timeout_released')
          }
        }
      }
      return true
    })
    if (released) {
      preSalesReleased += 1
      csReceptionClaimTimeoutsTotal.inc({ channel: 'pre_sales' })
    }
  }

  return { afterSalesReleased, preSalesReleased }
}

const cron = defineLeasedCron({
  name: 'cs-reception-claim-timeout',
  intervalMs: 2 * 60_000,
  async run() {
    const result = await releaseExpiredReceptionClaims()
    if (result.afterSalesReleased > 0 || result.preSalesReleased > 0) {
      logger.info(result, 'reception claim-timeout cron released idle claims')
    }
  },
})

export const startReceptionClaimTimeoutCron = cron.start
export const stopReceptionClaimTimeoutCron = cron.stop
