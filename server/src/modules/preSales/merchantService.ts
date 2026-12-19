import { Prisma } from '@prisma/client'
import {
  countPreSalesUnreadByConversationIds,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  lockPreSalesConversationForUpdate,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { conflict, notFound } from '../../lib/httpError.js'
import { csPreSalesEventsTotal } from '../../lib/metrics.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import { publishCsSyncBestEffort } from '../../lib/realtimeCsSync.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  readPeriodGroupLogicalState,
  readPeriodGroupLogicalStatesBatch,
} from '../customerServiceBilling/index.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { readMerchantCsConfig } from '../merchantCustomerService/index.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import {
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
  const [messages, logicalState, csConfig, unreadMap] = await Promise.all([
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
  ])

  return serializeMerchantDetail(
    conv,
    messages,
    logicalState,
    csConfig.serviceHoursText,
    unreadMap.get(conv.id) ?? 0,
  )
}

export async function claimPreSalesConversation(member: MerchantMember, conversationNo: string) {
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
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })

    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_human_claim', dbNow)
    // E1: claim emits cs.sync to buyer & merchant even without a bell notification.
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_claimed')
    csPreSalesEventsTotal.inc({ event: 'claim', outcome: 'claimed' })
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
) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true, merchantId: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  const hash = contentHash({
    op: 'pre_sales_merchant_reply',
    conversationId: pointer.id,
    body,
  })

  try {
    await prisma.$transaction(async (tx) => {
      // P0-01: serialize against revokeStaff & re-verify active membership/bans BEFORE replay or write.
      await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
      await lockMerchantStaffShared(tx, member.merchantId)
      await lockMerchantRowShared(tx, member.merchantId)
      await assertActiveMerchantMemberWriteInTx(tx, member)
      await lockPreSalesConversationForUpdate(tx, pointer.id)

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
      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: {
          ...(shouldSyncGrace
            ? { status: 'grace', graceCloseAt: logicalPeriod.effectiveGraceCloseAt }
            : {}),
          receptionStatus: 'human_active',
          claimedByUserId: member.userId,
          claimedAt: conv.claimedAt ?? dbNow,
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
) {
  const conv = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true },
  })
  if (!conv) throw notFound('售前会话不存在')

  const latest = await prisma.preSalesMessage.findFirst({
    where: { conversationId: conv.id },
    orderBy: { id: 'desc' },
    select: { id: true },
  })
  const clamped = Math.min(requestedLastReadMessageId, latest?.id ?? 0)
  const saved = await upsertReadCursorMonotonic(prisma, {
    principalUserId: member.userId,
    participantRole: 'merchant',
    conversationType: 'pre_sales',
    conversationId: conv.id,
    clampedLastReadMessageId: clamped,
  })
  await publishCsSyncBestEffort(member.userId, 'merchant', 'read_cursor')
  return {
    conversationNo,
    lastReadMessageId: saved.lastReadMessageId,
    lastReadAt: saved.lastReadAt.toISOString(),
  }
}
