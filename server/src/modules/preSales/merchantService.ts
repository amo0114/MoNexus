import { Prisma } from '@prisma/client'
import {
  countPreSalesUnreadByConversationIds,
  getPublicReceiptMessageId,
  upsertPublicReceiptMonotonic,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import {
  lockAccountGovernanceSharedAsc,
  lockCsReadReceiptsConfigShared,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  lockPreSalesConversationForUpdate,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { alreadyClaimed, conflict, forbidden, notFound } from '../../lib/httpError.js'
import { csPreSalesEventsTotal } from '../../lib/metrics.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx, recordCsSyncMetrics, type PendingCsSyncMetric } from '../../lib/realtimeCsSync.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  readPeriodGroupLogicalState,
  readPeriodGroupLogicalStatesBatch,
} from '../customerServiceBilling/index.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
import { readMerchantCsConfig } from '../merchantCustomerService/index.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import {
  assertActiveMerchantMemberReadInTx,
  assertActiveMerchantMemberWriteInTx,
  requireFreshMerchantMemberRead,
  type MerchantMember,
} from '../support/merchantMembers.js'
import {
  appendPreSalesEvent,
  contentHash,
  emitPreSalesCsSyncInTx,
  idempotencyReused,
  notifyPreSalesMerchantSide,
} from './core.js'
import type { merchantListQuerySchema } from './schema.js'
import {
  PRE_SALES_CONVERSATION_INCLUDE,
  PRE_SALES_MESSAGE_INCLUDE,
  serializeMerchantDetail,
  serializeMerchantListItem,
} from './serializers.js'
import type { z } from 'zod'

/** A shop member never handles a pre-sales conversation they opened as a buyer. */
function memberPreSalesWhere(member: MerchantMember): Prisma.PreSalesConversationWhereInput {
  return {
    merchantId: member.merchantId,
    buyerUserId: { not: member.userId },
  }
}

export async function listMerchantPreSales(
  member: MerchantMember,
  query: z.infer<typeof merchantListQuerySchema>,
) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const dbNow = await readDbClockTimestamp(prisma)

  const viewWhere: Record<typeof query.view, Prisma.PreSalesConversationWhereInput> = {
    active: { status: { in: ['open', 'grace'] } },
    waiting_human: { status: { in: ['open', 'grace'] }, receptionStatus: 'waiting_human' },
    mine: { status: { in: ['open', 'grace'] }, claimedByUserId: member.userId },
    closed: { status: 'closed' },
    all: {},
  }
  const where: Prisma.PreSalesConversationWhereInput = {
    AND: [memberPreSalesWhere(member), viewWhere[query.view]],
  }

  const [rows, total, csConfig] = await Promise.all([
    prisma.preSalesConversation.findMany({
      where,
      include: PRE_SALES_CONVERSATION_INCLUDE,
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.preSalesConversation.count({ where }),
    readMerchantCsConfig(prisma, member.merchantId),
  ])

  const [logicalStates, unreadMap] = await Promise.all([
    readPeriodGroupLogicalStatesBatch(prisma, rows.map((r) => r.servicePeriodGroupId), dbNow),
    countPreSalesUnreadByConversationIds(prisma, member.userId, 'merchant', rows.map((r) => r.id)),
  ])

  return {
    items: rows.map((conv) =>
      serializeMerchantListItem(
        conv,
        logicalStates.get(conv.servicePeriodGroupId),
        csConfig.serviceHoursText,
        unreadMap.get(conv.id) ?? 0,
      ),
    ),
    total,
    page,
    pageSize,
  }
}

export async function getMerchantPreSales(
  member: MerchantMember,
  conversationNo: string,
  afterMessageId?: number,
) {
  const conv = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    include: PRE_SALES_CONVERSATION_INCLUDE,
  })
  if (!conv) throw notFound('售前会话不存在')

  const dbNow = await readDbClockTimestamp(prisma)
  const [messages, logicalState, csConfig, unreadMap, receiptsEnabled] = await Promise.all([
    prisma.preSalesMessage.findMany({
      where: {
        conversationId: conv.id,
        ...(afterMessageId != null ? { id: { gt: afterMessageId } } : {}),
      },
      include: PRE_SALES_MESSAGE_INCLUDE,
      orderBy: [{ id: 'asc' }],
    }),
    readPeriodGroupLogicalState(prisma, conv.servicePeriodGroupId, dbNow),
    readMerchantCsConfig(prisma, member.merchantId),
    countPreSalesUnreadByConversationIds(prisma, member.userId, 'merchant', [conv.id]),
    getSystemConfigValue('csReadReceiptsEnabled'),
  ])

  return serializeMerchantDetail(
    conv,
    messages,
    logicalState,
    csConfig.serviceHoursText,
    unreadMap.get(conv.id) ?? 0,
    receiptsEnabled === 1 ? CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.toISOString() : null,
  )
}

export async function claimPreSalesConversation(
  member: MerchantMember,
  conversationNo: string,
  takeover = false,
) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true, merchantId: true, buyerUserId: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  await prisma.$transaction(async (tx) => {
    // P0-01: canonical lock order 3 (account gov SH) -> 3.5 (merchant-staff SH) -> 4 (Merchant SH) -> re-verify -> 5 (conv EX) -> 7 (period SH).
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, ...memberPreSalesWhere(member) },
    })
    if (!conv) throw notFound('售前会话不存在')

    // P2-02: evaluate logical state using authoritative DB clock strictly AFTER acquiring Slot 7 locks.
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    if (conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
      throw conflict('该售前会话已关闭，不能认领')
    }

    // M3a multi-staff guard (owner | staff):
    // - Already claimed by self -> idempotent 200 without resetting claimedAt or writing takeover event.
    // - Claimed by another member -> staff gets 409 ALREADY_CLAIMED (403 on takeover:true);
    //   owner gets 409 ALREADY_CLAIMED unless explicit takeover:true (atomic takeover + system event).
    if (conv.receptionStatus === 'human_active' && conv.claimedByUserId === member.userId) {
      if (takeover && member.memberRole !== 'owner') {
        throw forbidden('只有店主可以发起强制接管')
      }
      return
    }
    const claimedByOther = conv.receptionStatus === 'human_active'
      && conv.claimedByUserId !== null
      && conv.claimedByUserId !== member.userId
    if (claimedByOther) {
      if (takeover) {
        if (member.memberRole !== 'owner') {
          throw forbidden('只有店主可以强制接管他人已认领的售前会话')
        }
      } else {
        throw alreadyClaimed('该售前会话已由其他客服认领，如需强制接管请由店主确认后操作')
      }
    } else if (takeover && member.memberRole !== 'owner') {
      throw forbidden('只有店主可以发起强制接管')
    }

    const hasUnansweredBuyerMessage = conv.latestBuyerMessageId != null
      && !(await tx.preSalesMessage.findFirst({
        where: {
          conversationId: conv.id,
          kind: 'message',
          authorRole: 'merchant',
          senderType: 'human',
          id: { gt: conv.latestBuyerMessageId },
        },
        select: { id: true },
      }))

    const idleTimeoutMin = await getSystemConfigValue('csReceptionIdleTimeoutMin', tx)
    const claimExpiresAt = hasUnansweredBuyerMessage
      ? new Date(dbNow.getTime() + idleTimeoutMin * 60_000)
      : null

    await tx.preSalesConversation.update({
      where: { id: conv.id },
      data: {
        receptionStatus: 'human_active',
        claimedByUserId: member.userId,
        claimedAt: dbNow,
        claimExpiresAt,
        clarifyConsecutive: 0,
        // P2-01: ordinary claim emits no public PreSalesMessage, so never bump buyer-visible lastActivityAt;
        // owner takeover writes a public `owner_takeover` event below and advances lastActivityAt.
        ...(claimedByOther && takeover ? { lastActivityAt: dbNow } : {}),
        version: { increment: 1 },
      },
    })

    if (claimedByOther && takeover) {
      await appendPreSalesEvent(tx, conv.id, 'owner_takeover', '店主已接管该售前会话', dbNow)
    }

    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_human_claim', dbNow)
    // E1: claim emits cs.sync to buyer & merchant even without a bell notification.
    await emitPreSalesCsSyncInTx(tx, conv, claimedByOther && takeover ? 'presales_owner_takeover' : 'presales_claimed')
    csPreSalesEventsTotal.inc({ event: 'claim', outcome: claimedByOther && takeover ? 'takeover' : 'claimed' })
  })

  const freshMember = await requireFreshMerchantMemberRead(member)
  return getMerchantPreSales(freshMember, conversationNo)
}

export async function releasePreSalesConversation(member: MerchantMember, conversationNo: string) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true, merchantId: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  await prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, ...memberPreSalesWhere(member) },
    })
    if (!conv) throw notFound('售前会话不存在')

    // P2-02: real-time logical grace-close enforcement after Slot 7 lock.
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    if (conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
      throw conflict('该售前会话已关闭，无法释放接待')
    }
    if (conv.receptionStatus !== 'human_active') return

    // M3a multi-staff guard: only current claimant or shop owner may release.
    if (conv.claimedByUserId !== member.userId && member.memberRole !== 'owner') {
      throw forbidden('仅当前认领客服或店主可释放该售前会话接待')
    }

    await tx.preSalesConversation.update({
      where: { id: conv.id },
      data: {
        receptionStatus: 'waiting_human',
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })
    const event = await appendPreSalesEvent(tx, conv.id, 'human_released', '客服已释放接待，等待其他人工接手', dbNow)
    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_human_release', dbNow)
    await notifyPreSalesMerchantSide(
      tx,
      { ...conv, claimedByUserId: null },
      'presales.buyer_handoff_merchant',
      event.id,
      { actorUserId: member.userId, everyone: true },
    )
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_released')
    csPreSalesEventsTotal.inc({ event: 'release', outcome: 'released' })
  })

  const freshMember = await requireFreshMerchantMemberRead(member)
  return getMerchantPreSales(freshMember, conversationNo)
}

export async function replyAsMerchantPreSales(
  member: MerchantMember,
  conversationNo: string,
  body: string,
  requestKey: string,
  takeover = false,
) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true, merchantId: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  // M1 backwards-compatible canonical payload hash (design.md §3.2):
  // omit `takeover` unless explicitly `true` so M1 historical == M3a omitted == M3a `false`.
  const legacyPayload = {
    op: 'pre_sales_merchant_reply',
    conversationId: pointer.id,
    body,
  }
  const hash = contentHash({
    ...legacyPayload,
    ...(takeover === true ? { takeover: true } : {}),
  })

  try {
    await prisma.$transaction(async (tx) => {
      // P0-01 + P1-02:
      // 1. Identity & resource permission re-verification under canonical lock order (3 -> 3.5 -> 4 -> 5).
      await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
      await lockMerchantStaffShared(tx, member.merchantId)
      await lockMerchantRowShared(tx, member.merchantId)
      await assertActiveMerchantMemberWriteInTx(tx, member)
      await lockPreSalesConversationForUpdate(tx, pointer.id)

      // 2. Succeeded request replay & digest conflict check BEFORE claim/takeover check (P1-02):
      //    replaying an already-succeeded reply MUST NEVER return 409 ALREADY_CLAIMED or re-takeover.
      const raced = await tx.preSalesMessage.findFirst({
        where: { authorUserId: member.userId, requestKey },
        select: { id: true, conversationId: true, requestHash: true },
      })
      if (raced) {
        if (raced.conversationId !== pointer.id || raced.requestHash !== hash) throw idempotencyReused()
        return
      }

      const conv = await tx.preSalesConversation.findFirst({
        where: { id: pointer.id, ...memberPreSalesWhere(member) },
      })
      if (!conv) throw notFound('售前会话不存在')

      const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
      const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
      if (conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
        throw conflict('该售前会话已关闭，无法继续回复')
      }

      // 3. Current claim conflict & explicit owner takeover guard.
      const claimedByOther = conv.receptionStatus === 'human_active'
        && conv.claimedByUserId !== null
        && conv.claimedByUserId !== member.userId
      if (claimedByOther) {
        if (takeover) {
          if (member.memberRole !== 'owner') {
            throw forbidden('只有店主可以强制接管他人已认领的售前会话')
          }
        } else {
          throw alreadyClaimed('该售前会话已由其他客服认领，如需接管回复请由店主确认后操作')
        }
      } else if (takeover && member.memberRole !== 'owner') {
        throw forbidden('只有店主可以发起强制接管')
      }

      if (claimedByOther && takeover) {
        await appendPreSalesEvent(tx, conv.id, 'owner_takeover', '店主已接管该售前会话', dbNow)
      }

      // 4. Persist public merchant message and update reception state.
      const message = await tx.preSalesMessage.create({
        data: {
          conversationId: conv.id,
          authorUserId: member.userId,
          authorRole: 'merchant',
          senderType: 'human',
          kind: 'message',
          body,
          contextProductIdSnapshot: conv.sourceProductId,
          requestKey,
          requestHash: hash,
          createdAt: dbNow,
        },
      })

      const shouldSyncGrace = conv.status === 'open' && logicalPeriod.logicalStatus === 'grace'
      const nextClaimedAt = conv.receptionStatus === 'human_active' && conv.claimedByUserId === member.userId
        ? (conv.claimedAt ?? dbNow)
        : dbNow
      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: {
          ...(shouldSyncGrace
            ? { status: 'grace', graceCloseAt: logicalPeriod.effectiveGraceCloseAt }
            : {}),
          receptionStatus: 'human_active',
          claimedByUserId: member.userId,
          claimedAt: nextClaimedAt,
          // Human replied -> clear idle countdown (design.md §3.2).
          claimExpiresAt: null,
          clarifyConsecutive: 0,
          lastActivityAt: dbNow,
          version: { increment: 1 },
        },
      })

      await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_human_reply', dbNow)
      if (!(await isAccountBanned(conv.buyerUserId, tx))) {
        await NotificationDispatcher.emitPreSales(
          {
            type: 'presales.merchant_replied_buyer',
            recipientUserId: conv.buyerUserId,
            recipientRole: 'user',
            conversation: { id: conv.id, conversationNo: conv.conversationNo, merchantId: conv.merchantId },
            occurrenceId: message.id,
          },
          tx,
        )
      }
      await emitPreSalesCsSyncInTx(tx, conv, 'presales_merchant_reply')
      csPreSalesEventsTotal.inc({ event: 'merchant_reply', outcome: 'sent' })
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw idempotencyReused()
    }
    throw err
  }

  const freshMember = await requireFreshMerchantMemberRead(member)
  return getMerchantPreSales(freshMember, conversationNo)
}

export async function closeAsMerchantPreSales(member: MerchantMember, conversationNo: string) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true, merchantId: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  await prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, ...memberPreSalesWhere(member) },
    })
    if (!conv) throw notFound('售前会话不存在')
    if (conv.status === 'closed') return

    // P2-02: reject manual close once the 7-day grace window has logically ended so `service_grace_ended` is never overwritten.
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    if (!logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
      throw conflict('该售前会话已因服务期收尾结束关闭')
    }

    await tx.preSalesConversation.update({
      where: { id: conv.id },
      data: {
        status: 'closed',
        closeReason: 'merchant_closed',
        closedAt: dbNow,
        receptionStatus: conv.receptionStatus === 'human_active' ? 'waiting_human' : conv.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })
    await appendPreSalesEvent(tx, conv.id, 'closed_by_merchant', '商家已关闭该售前会话', dbNow)
    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_close', dbNow)
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_closed')
  })

  const freshMember = await requireFreshMerchantMemberRead(member)
  return getMerchantPreSales(freshMember, conversationNo)
}

export async function markMerchantPreSalesRead(
  member: MerchantMember,
  conversationNo: string,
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

    const conv = await tx.preSalesConversation.findFirst({
      where: { conversationNo, ...memberPreSalesWhere(member) },
      select: { id: true, buyerUserId: true },
    })
    if (!conv) throw notFound('售前会话不存在')

    const dbNow = await readDbClockTimestamp(tx)
    const latest = await tx.preSalesMessage.findFirst({
      where: { conversationId: conv.id },
      orderBy: { id: 'desc' },
      select: { id: true },
    })
    const clamped = Math.min(requestedLastReadMessageId, latest?.id ?? 0)
    const saved = await upsertReadCursorMonotonic(tx, {
      principalUserId: member.userId,
      participantRole: 'merchant',
      conversationType: 'pre_sales',
      conversationId: conv.id,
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
        // Exact target match only (never clamp to latest): must be a post-cutoff buyer human public message.
        const eligibleTarget = await tx.preSalesMessage.findFirst({
          where: {
            id: requestedPublicReceiptMessageId,
            conversationId: conv.id,
            kind: 'message',
            authorRole: 'buyer',
            senderType: 'human',
            authorUserId: conv.buyerUserId,
            createdAt: { gte: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT },
          },
          select: { id: true },
        })
        if (eligibleTarget) {
          const receipt = await upsertPublicReceiptMonotonic(tx, {
            conversationType: 'pre_sales',
            conversationId: conv.id,
            targetMessageId: eligibleTarget.id,
            now: dbNow,
          })
          publicReceiptMessageId = receipt.lastViewedPublicMessageId > 0 ? receipt.lastViewedPublicMessageId : null
          publicReceiptAdvanced = receipt.advanced
        } else {
          publicReceiptMessageId = await getPublicReceiptMessageId(tx, 'pre_sales', conv.id)
        }
      } else {
        publicReceiptMessageId = await getPublicReceiptMessageId(tx, 'pre_sales', conv.id)
      }
    }

    if (saved.advanced) {
      await emitCsSyncInTx(tx, member.userId, 'merchant', 'read_cursor', { deferMetrics: metrics })
    }
    if (publicReceiptAdvanced) {
      await emitCsSyncInTx(tx, conv.buyerUserId, 'buyer', 'read_receipt', { deferMetrics: metrics })
    }

    return {
      result: {
        conversationNo,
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
