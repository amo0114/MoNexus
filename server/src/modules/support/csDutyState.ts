import type { SupportTicket } from '@prisma/client'
import {
  readEffectiveDutyState,
  type CsDutyStatus,
  type CsMemberActor,
  type EffectiveCsDutyState,
} from '../../lib/csAccessPolicy.js'
import { COLD_PG_CONCURRENCY_WINDOW_MS } from '../../lib/csPresence.js'
import {
  computeShopPgStateSignature,
  syncPresenceAfterDutyStatusChange,
} from '../../lib/csPresenceSync.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantCsDutyExclusive,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  lockPreSalesConversationForUpdate,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { badRequest, HttpError } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { supersedeActiveTasksBatchInTx, type CsTaskChannel } from '../customerServiceTasks/index.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import {
  appendEvent,
  emitSupportTicketCsSyncInTx,
  lockTicket,
  touchInternalData,
  type Tx,
} from './core.js'
import {
  assertActiveMerchantMemberReadInTx,
  assertActiveMerchantMemberWriteInTx,
  merchantMemberIds,
  notifyMerchantSide,
  type MerchantMember,
} from './merchantMembers.js'

type DbRead = Tx | typeof prisma

export async function readMemberDutyState(
  db: DbRead,
  member: Pick<CsMemberActor, 'userId' | 'merchantId' | 'memberRole' | 'staffId'>,
): Promise<EffectiveCsDutyState> {
  const row = await db.merchantCsDutyState.findUnique({
    where: { merchantId_userId: { merchantId: member.merchantId, userId: member.userId } },
    select: { staffId: true, dutyStatus: true, statusUpdatedAt: true, version: true },
  })
  return readEffectiveDutyState(row, member)
}

export async function updateMemberDutyStatus(
  member: MerchantMember,
  input: {
    dutyStatus: CsDutyStatus
    releaseActiveClaims?: boolean
    expectedVersion?: number
    expectedTenureKey?: string
  },
) {
  const releaseActiveClaims = input.releaseActiveClaims === true
  if (releaseActiveClaims) {
    if (input.dutyStatus !== 'offline') {
      throw badRequest('仅退出接待（offline）时允许同时释放当前认领会话')
    }
    if (input.expectedVersion === undefined || !input.expectedTenureKey) {
      throw badRequest('释放当前认领会话必须携带 expectedVersion 与 expectedTenureKey')
    }
  }

  const txOutcome = await prisma.$transaction(async (tx) => {
    // Canonical lock order:
    // Slot 3 SH -> Slot 3.5 SH -> Slot 4 SH -> live membership/capability check ->
    // Slot 4.5 EX -> [Phase 1: PreSales id ASC EX -> Phase 2: SupportTicket id ASC EX -> Phase 3 -> Phase 4: Slot 8 EX].
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)

    // `-> active` and `releaseActiveClaims: true` both require `orders.existing.write` (`canWrite`).
    const actor = input.dutyStatus === 'active' || releaseActiveClaims
      ? await assertActiveMerchantMemberWriteInTx(tx, member)
      : await assertActiveMerchantMemberReadInTx(tx, member)

    await lockMerchantCsDutyExclusive(tx, member.merchantId, member.userId)
    const now = await readDbClockTimestamp(tx)

    const existingRow = await tx.merchantCsDutyState.findUnique({
      where: { merchantId_userId: { merchantId: member.merchantId, userId: member.userId } },
      select: { staffId: true, dutyStatus: true, statusUpdatedAt: true, version: true },
    })
    const effective = readEffectiveDutyState(existingRow, actor)
    const prevDutyStatus = effective.dutyStatus
    const prevVersion = existingRow ? existingRow.version : 0
    const prevStatusUpdatedAt = existingRow ? existingRow.statusUpdatedAt : null
    const recentSelfWrite =
      prevVersion > 0
      && prevStatusUpdatedAt !== null
      && (now.getTime() - prevStatusUpdatedAt.getTime()) < COLD_PG_CONCURRENCY_WINDOW_MS

    // Dual CAS: tenure key guards cross-tenure / absent-row / consecutive re-hire retries;
    // version guards same-tenure delayed retries (including offline -> offline release).
    if (input.expectedTenureKey !== undefined && input.expectedTenureKey !== effective.dutyTenureKey) {
      throw new HttpError(409, 'STATE_CONFLICT', '当前任职期或店铺状态已变更，请刷新后重试')
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== effective.version) {
      throw new HttpError(409, 'STATE_CONFLICT', '值班状态已变更，请刷新后重试')
    }

    const statusChanged = !effective.isCurrentTenure || effective.dutyStatus !== input.dutyStatus
    const mustWrite = statusChanged || releaseActiveClaims

    let finalVersion = effective.version
    let finalUpdatedAt = effective.statusUpdatedAt

    if (mustWrite) {
      // Single canonical formula across PUT /duty-status, revokeStaff, and acceptInvite:
      // every real change OR releaseActiveClaims=true (even 0 released or absent row 0 -> 1) consumes one version.
      finalVersion = (existingRow ? existingRow.version : 0) + 1
      finalUpdatedAt = now
      await tx.merchantCsDutyState.upsert({
        where: { merchantId_userId: { merchantId: member.merchantId, userId: member.userId } },
        create: {
          merchantId: member.merchantId,
          userId: member.userId,
          staffId: actor.staffId,
          dutyStatus: input.dutyStatus,
          statusUpdatedAt: now,
          updatedByUserId: actor.userId,
          version: finalVersion,
          createdAt: now,
          updatedAt: now,
        },
        update: {
          staffId: actor.staffId,
          dutyStatus: input.dutyStatus,
          statusUpdatedAt: now,
          updatedByUserId: actor.userId,
          version: finalVersion,
          updatedAt: now,
        },
      })
    }

    let releasedPreSalesCount = 0
    let releasedAfterSalesCount = 0

    if (releaseActiveClaims) {
      const [preSalesCandidates, ticketCandidates] = await Promise.all([
        tx.preSalesConversation.findMany({
          where: {
            merchantId: actor.merchantId,
            status: { not: 'closed' },
            receptionStatus: 'human_active',
            claimedByUserId: actor.userId,
          },
          select: { id: true },
          orderBy: { id: 'asc' },
        }),
        tx.supportTicket.findMany({
          where: {
            merchantId: actor.merchantId,
            channel: 'merchant',
            status: { not: 'closed' },
            receptionStatus: 'human_active',
            claimedByUserId: actor.userId,
          },
          select: { id: true },
          orderBy: { id: 'asc' },
        }),
      ])

      // Phase 1: pre-lock all candidate PreSalesConversation rows in strictly ascending ID order.
      for (const candidate of preSalesCandidates) {
        await lockPreSalesConversationForUpdate(tx, candidate.id)
      }
      // Phase 2: pre-lock all candidate SupportTicket rows in strictly ascending ID order.
      const lockedTickets: SupportTicket[] = []
      for (const candidate of ticketCandidates) {
        lockedTickets.push(await lockTicket(tx, candidate.id))
      }

      // Phase 3: re-verify locked rows (skips any conversation concurrently taken over!) and mutate.
      const taskInvalidationTargets: Array<{ channel: CsTaskChannel; conversationId: number }> = []
      const shopMembers = await merchantMemberIds(tx, actor.merchantId)

      for (const candidate of preSalesCandidates) {
        const conv = await tx.preSalesConversation.findUnique({ where: { id: candidate.id } })
        if (
          !conv
          || conv.merchantId !== actor.merchantId
          || conv.status === 'closed'
          || conv.receptionStatus !== 'human_active'
          || conv.claimedByUserId !== actor.userId
        ) {
          continue
        }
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
            body: '客服已退出接待并释放会话，等待其他人工接手',
            eventCode: 'human_released',
            createdAt: now,
          },
        })
        taskInvalidationTargets.push({ channel: 'pre_sales', conversationId: conv.id })
        for (const uid of new Set(shopMembers)) {
          if (uid === actor.userId || uid === conv.buyerUserId) continue
          if (await isAccountBanned(uid, tx)) continue
          await NotificationDispatcher.emitPreSales(
            {
              type: 'presales.buyer_handoff_merchant',
              recipientUserId: uid,
              recipientRole: 'merchant',
              conversation: { id: conv.id, conversationNo: conv.conversationNo, merchantId: conv.merchantId },
              occurrenceId: event.id,
            },
            tx,
          )
        }
        if (!(await isAccountBanned(conv.buyerUserId, tx))) {
          await emitCsSyncInTx(tx, conv.buyerUserId, 'buyer', 'presales_released')
        }
        releasedPreSalesCount += 1
      }

      for (const ticket of lockedTickets) {
        if (
          ticket.merchantId !== actor.merchantId
          || ticket.channel !== 'merchant'
          || ticket.status === 'closed'
          || ticket.receptionStatus !== 'human_active'
          || ticket.claimedByUserId !== actor.userId
        ) {
          continue
        }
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
          },
        })
        const event = await appendEvent(
          tx,
          ticket.id,
          'human_released',
          '客服已退出接待并释放会话，等待其他人工接手',
          'merchant_internal',
          now,
        )
        taskInvalidationTargets.push({ channel: 'after_sales', conversationId: ticket.id })
        await notifyMerchantSide(tx, ticket, 'support.buyer_handoff_merchant', event.id, {
          actorUserId: actor.userId,
          everyone: true,
        })
        await emitSupportTicketCsSyncInTx(tx, ticket, 'support_released')
        releasedAfterSalesCount += 1
      }

      // Phase 4: single unified Slot 8 batch lock across both channels.
      if (taskInvalidationTargets.length > 0) {
        await supersedeActiveTasksBatchInTx(tx, taskInvalidationTargets, 'superseded_by_human_release', now)
      }
    }

    const notifiedMerchantUserIds: number[] = []
    if (mustWrite) {
      const shopMembers = await merchantMemberIds(tx, actor.merchantId)
      const eligible: number[] = []
      for (const uid of new Set(shopMembers)) {
        if (!(await isAccountBanned(uid, tx))) {
          eligible.push(uid)
        }
      }
      if (eligible.length > 0) {
        await emitCsSyncInTx(tx, eligible, 'merchant', 'duty_status_changed')
        notifiedMerchantUserIds.push(...eligible)
      }
    }

    const expectedPgSignature = mustWrite
      ? await computeShopPgStateSignature(tx, actor.merchantId)
      : null

    return {
      response: {
        dutyStatus: input.dutyStatus,
        statusUpdatedAt: finalUpdatedAt ? finalUpdatedAt.toISOString() : null,
        version: finalVersion,
        dutyTenureKey: effective.dutyTenureKey,
        releasedPreSalesCount,
        releasedAfterSalesCount,
      },
      postCommit: mustWrite
        ? {
            merchantId: actor.merchantId,
            userId: actor.userId,
            prevDutyStatus,
            recentSelfWrite,
            alreadyNotifiedMerchantUserIds: notifiedMerchantUserIds,
            expectedPgSignature,
          }
        : null,
    }
  })

  if (txOutcome.postCommit) {
    await syncPresenceAfterDutyStatusChange(txOutcome.postCommit)
  }
  return txOutcome.response
}
