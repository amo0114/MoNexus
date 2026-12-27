import { Prisma } from '@prisma/client'
import { loadPreSalesMerchantListSummariesBatch } from '../../lib/conversationListSummaries.js'
import {
  countPreSalesUnreadByConversationIds,
  getPublicReceiptMessageId,
  upsertPublicReceiptMonotonic,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import {
  canForceTakeover,
  evaluatePreSalesAccess,
  isValidPublicReceiptEpoch,
  type ViewerAccess,
} from '../../lib/csAccessPolicy.js'
import {
  lockAccountGovernanceSharedAsc,
  lockCsReadReceiptsConfigShared,
  lockMerchantCsDutyShared,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  lockPreSalesConversationForUpdate,
  lockPreSalesConversationShared,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import {
  alreadyClaimed,
  conversationActionForbidden,
  conversationClaimRequired,
  conversationTakeoverForbidden,
  dutyStatusNotActive,
  HttpError,
  notFound,
  stateConflict,
} from '../../lib/httpError.js'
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
import { readMemberDutyState } from '../support/csDutyState.js'
import { recordOwnerTakeoverAuditInTx } from '../support/csTeamPolicy.js'
import {
  assertActiveMerchantMemberReadInTx,
  assertActiveMerchantMemberWriteInTx,
  type MerchantMember,
  type VerifiedMerchantMemberTx,
} from '../support/merchantMembers.js'
import {
  appendPreSalesEvent,
  contentHash,
  emitPreSalesCsSyncInTx,
  idempotencyReused,
  notifyPreSalesMerchantSide,
  type Tx,
} from './core.js'
import type { merchantListQuerySchema } from './schema.js'
import {
  PRE_SALES_CONVERSATION_INCLUDE,
  PRE_SALES_MESSAGE_INCLUDE,
  serializeMerchantDetail,
  serializeMerchantListItem,
  type PreSalesConversationRow,
} from './serializers.js'
import type { z } from 'zod'

export type MerchantPreSalesRedactedAction = 'released' | 'closed'

/** A shop member never handles a pre-sales conversation they opened as a buyer. */
function memberPreSalesWhere(
  member: Pick<MerchantMember, 'merchantId' | 'userId'>,
): Prisma.PreSalesConversationWhereInput {
  return {
    merchantId: member.merchantId,
    buyerUserId: { not: member.userId },
  }
}

function preSalesDiscoverableWhere(
  member: Pick<MerchantMember, 'merchantId' | 'userId' | 'memberRole' | 'staffId'>,
  sharedReadEnabled: boolean,
  logicallyClosedGroupIds: readonly number[],
): Prisma.PreSalesConversationWhereInput {
  const base = memberPreSalesWhere(member)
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

export async function listMerchantPreSales(
  member: MerchantMember,
  query: z.infer<typeof merchantListQuerySchema>,
) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  return prisma.$transaction(async (tx) => {
    // Linearize list authorization against concurrent revokeStaff and updateSharedRead (Slot 3.5 EX).
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    const [dbNow, csConfig, candidateGroups] = await Promise.all([
      readDbClockTimestamp(tx),
      readMerchantCsConfig(tx, member.merchantId, { lockShare: true }),
      tx.customerServicePeriodGroup.findMany({
        where: { merchantId: actor.merchantId },
        select: { id: true },
      }),
    ])

    const allLogicalStates = await readPeriodGroupLogicalStatesBatch(
      tx,
      candidateGroups.map((g) => g.id),
      dbNow,
    )
    const logicallyClosedGroupIds = [...allLogicalStates.entries()]
      .filter(([, state]) => state.logicalStatus === 'closed')
      .map(([groupId]) => groupId)

    const notLogicallyClosedWhere: Prisma.PreSalesConversationWhereInput = logicallyClosedGroupIds.length > 0
      ? { servicePeriodGroupId: { notIn: logicallyClosedGroupIds } }
      : {}
    const logicallyClosedWhere: Prisma.PreSalesConversationWhereInput = logicallyClosedGroupIds.length > 0
      ? { OR: [{ status: 'closed' }, { servicePeriodGroupId: { in: logicallyClosedGroupIds } }] }
      : { status: 'closed' }

    const viewWhere: Record<typeof query.view, Prisma.PreSalesConversationWhereInput> = {
      active: { status: { in: ['open', 'grace'] }, ...notLogicallyClosedWhere },
      waiting_human: { status: { in: ['open', 'grace'] }, ...notLogicallyClosedWhere, receptionStatus: 'waiting_human' },
      mine: { status: { in: ['open', 'grace'] }, ...notLogicallyClosedWhere, receptionStatus: 'human_active', claimedByUserId: actor.userId },
      closed: logicallyClosedWhere,
      all: {},
    }
    const where: Prisma.PreSalesConversationWhereInput = {
      AND: [
        preSalesDiscoverableWhere(actor, csConfig.staffSharedReadEnabled, logicallyClosedGroupIds),
        viewWhere[query.view],
      ],
    }

    const [rows, total] = await Promise.all([
      tx.preSalesConversation.findMany({
        where,
        include: PRE_SALES_CONVERSATION_INCLUDE,
        orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      tx.preSalesConversation.count({ where }),
    ])

    const rowIds = rows.map((r) => r.id)
    const [unreadMap, summaryMap] = await Promise.all([
      countPreSalesUnreadByConversationIds(tx, actor.userId, 'merchant', rowIds),
      loadPreSalesMerchantListSummariesBatch(tx, {
        conversationIds: rowIds,
        actor,
        sharedReadEnabled: csConfig.staffSharedReadEnabled,
        logicallyClosedGroupIds,
      }),
    ])

    const serializedItems: ReturnType<typeof serializeMerchantListItem>[] = []
    let droppedUndiscoverable = 0
    for (const conv of rows) {
      const logical = allLogicalStates.get(conv.servicePeriodGroupId)
      const logicalClosed = !logical || logical.logicalStatus === 'closed'
      const initialAccess = evaluatePreSalesAccess(actor, conv, {
        sharedReadEnabled: csConfig.staffSharedReadEnabled,
        logicalClosed,
      })
      const summary = summaryMap.get(conv.id)
      const liveAuth = summary?.liveAuth
      if (!liveAuth) {
        droppedUndiscoverable += 1
        continue
      }
      const liveConv: PreSalesConversationRow = {
        ...conv,
        status: liveAuth.status,
        receptionStatus: liveAuth.receptionStatus,
        claimedByUserId: liveAuth.claimedByUserId,
        claimedBy: liveAuth.claimedByUserId === conv.claimedByUserId ? conv.claimedBy : null,
        lastHandledByUserId: liveAuth.lastHandledByUserId,
        lastHandledStaffId: liveAuth.lastHandledStaffId,
        claimEpoch: liveAuth.claimEpoch,
      }
      // P0-04: evaluate viewerAccess strictly from the same MVCC snapshot as the LATERAL preview.
      const liveAccess = evaluatePreSalesAccess(actor, liveConv, {
        sharedReadEnabled: csConfig.staffSharedReadEnabled,
        logicalClosed,
      })
      if (!liveAccess.canDiscover) {
        droppedUndiscoverable += 1
        continue
      }
      const effectiveViewerAccess =
        !initialAccess.viewerAccess.canReadFullText && liveAccess.viewerAccess.canReadFullText
          ? initialAccess.viewerAccess
          : liveAccess.viewerAccess
      const lastMessage =
        effectiveViewerAccess.canReadFullText && summary.authorized
          ? summary.lastMessage
          : null
      serializedItems.push(
        serializeMerchantListItem(
          liveConv,
          logical,
          csConfig.serviceHoursText,
          unreadMap.get(conv.id) ?? 0,
          effectiveViewerAccess,
          lastMessage,
        ),
      )
    }

    return {
      items: serializedItems,
      total: Math.max(serializedItems.length, total - droppedUndiscoverable),
      page,
      pageSize,
    }
  })
}

async function serializePreSalesDetailInTx(
  tx: Tx,
  actor: VerifiedMerchantMemberTx,
  conv: PreSalesConversationRow,
  logicalState: Awaited<ReturnType<typeof readPeriodGroupLogicalState>>,
  serviceHoursText: string | null,
  viewerAccess: ViewerAccess,
  afterMessageId?: number,
) {
  const [messages, unreadMap, receiptsEnabled] = await Promise.all([
    tx.preSalesMessage.findMany({
      where: {
        conversationId: conv.id,
        ...(afterMessageId != null ? { id: { gt: afterMessageId } } : {}),
      },
      include: PRE_SALES_MESSAGE_INCLUDE,
      orderBy: [{ id: 'asc' }],
    }),
    countPreSalesUnreadByConversationIds(tx, actor.userId, 'merchant', [conv.id]),
    getSystemConfigValue('csReadReceiptsEnabled', tx),
  ])

  return serializeMerchantDetail(
    conv,
    messages,
    logicalState,
    serviceHoursText,
    unreadMap.get(conv.id) ?? 0,
    receiptsEnabled === 1 ? CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.toISOString() : null,
    viewerAccess,
  )
}

/**
 * Linearizable pre-sales full-text / incremental detail read (P0-02):
 * Holds Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH (PreSalesConversation FOR SHARE) ->
 * 6 SH (MerchantCsConfig FOR SHARE) -> 7 SH (PeriodGroup/Entitlement FOR SHARE).
 */
export async function getMerchantPreSales(
  member: MerchantMember,
  conversationNo: string,
  afterMessageId?: number,
) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockPreSalesConversationShared(tx, pointer.id)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const conv = await tx.preSalesConversation.findUnique({
      where: { id: pointer.id },
      include: PRE_SALES_CONVERSATION_INCLUDE,
    })
    if (!conv || conv.merchantId !== actor.merchantId || conv.buyerUserId === actor.userId) {
      throw notFound('售前会话不存在')
    }
    const logicalState = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const access = evaluatePreSalesAccess(actor, conv, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
      logicalClosed: !logicalState || logicalState.logicalStatus === 'closed',
    })
    if (!access.canDiscover) throw notFound('售前会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该售前会话后再查看全文')
    }
    return serializePreSalesDetailInTx(
      tx,
      actor,
      conv,
      logicalState,
      csConfig.serviceHoursText,
      access.viewerAccess,
      afterMessageId,
    )
  })
}

async function readPostActionPreSalesResult(
  member: MerchantMember,
  conversationId: number,
  action: MerchantPreSalesRedactedAction,
) {
  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockPreSalesConversationShared(tx, conversationId)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const conv = await tx.preSalesConversation.findUnique({
      where: { id: conversationId },
      include: PRE_SALES_CONVERSATION_INCLUDE,
    })
    if (!conv || conv.merchantId !== actor.merchantId || conv.buyerUserId === actor.userId) {
      throw notFound('售前会话不存在')
    }
    const logicalState = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const access = evaluatePreSalesAccess(actor, conv, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
      logicalClosed: !logicalState || logicalState.logicalStatus === 'closed',
    })
    if (access.canReadFullText) {
      return serializePreSalesDetailInTx(
        tx,
        actor,
        conv,
        logicalState,
        csConfig.serviceHoursText,
        access.viewerAccess,
      )
    }
    return {
      accessState: 'redacted_after_action' as const,
      action,
      conversationNo: conv.conversationNo,
      status: !logicalState || logicalState.logicalStatus === 'closed' ? 'closed' : conv.status,
      receptionStatus: conv.receptionStatus,
      viewerAccess: access.viewerAccess,
    }
  })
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
    // Canonical lock order: 3 SH -> 3.5 SH -> 4 SH -> 4.5 SH (duty) -> 5 EX (conv) -> 6 SH (config) -> 7 SH (period).
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockMerchantCsDutyShared(tx, member.merchantId, member.userId)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, ...memberPreSalesWhere(member) },
    })
    if (!conv) throw notFound('售前会话不存在')

    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    const logicalClosed = conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed'

    const access = evaluatePreSalesAccess(actor, conv, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
      logicalClosed,
    })

    // Step 3: strict-mode hidden (or lost queue claim race to colleague) ALWAYS returns 404!
    if (!access.canDiscover) throw notFound('售前会话不存在')

    // Step 5b: status check (including logically closed grace period)
    if (logicalClosed) {
      throw stateConflict('该售前会话已关闭，不能认领')
    }

    // Step 5c: takeover authorization
    if (takeover && !canForceTakeover(actor)) {
      throw conversationTakeoverForbidden('只有店主可以发起强制接管')
    }

    // Idempotent self-claim
    if (access.isActiveClaimant) {
      return
    }

    // Step 5d: reception conflict
    if (access.isClaimedByOther) {
      if (!takeover) {
        throw alreadyClaimed('该售前会话已由其他客服认领，如需强制接管请由店主确认后操作')
      }
    } else if (!access.isOwner) {
      // Step 5e: ordinary staff claiming an unclaimed pre-sales conversation requires `dutyStatus === 'active'`.
      const duty = await readMemberDutyState(tx, actor)
      if (duty.dutyStatus !== 'active') {
        throw dutyStatusNotActive()
      }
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
        claimedByUserId: actor.userId,
        claimedAt: dbNow,
        claimExpiresAt,
        lastHandledByUserId: actor.userId,
        lastHandledStaffId: actor.staffId,
        claimEpoch: { increment: 1 },
        clarifyConsecutive: 0,
        ...(access.isClaimedByOther && takeover ? { lastActivityAt: dbNow } : {}),
        version: { increment: 1 },
      },
    })

    if (access.isClaimedByOther && takeover && conv.claimedByUserId !== null) {
      await appendPreSalesEvent(tx, conv.id, 'owner_takeover', '店主已接管该售前会话', dbNow)
      await recordOwnerTakeoverAuditInTx(tx, {
        merchantId: actor.merchantId,
        actorUserId: actor.userId,
        channel: 'pre_sales',
        targetRef: conv.conversationNo,
        previousClaimantUserId: conv.claimedByUserId,
        nextClaimantUserId: actor.userId,
        now: dbNow,
      })
    }

    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_human_claim', dbNow)
    await emitPreSalesCsSyncInTx(tx, conv, access.isClaimedByOther && takeover ? 'presales_owner_takeover' : 'presales_claimed')
    csPreSalesEventsTotal.inc({ event: 'claim', outcome: access.isClaimedByOther && takeover ? 'takeover' : 'claimed' })
  })

  return getMerchantPreSales(member, conversationNo)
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
    const actor = await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, ...memberPreSalesWhere(member) },
    })
    if (!conv) throw notFound('售前会话不存在')

    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    const logicalClosed = conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed'
    const access = evaluatePreSalesAccess(actor, conv, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
      logicalClosed,
    })

    if (!access.canDiscover) throw notFound('售前会话不存在')
    if (!access.canReadFullText) {
      throw new HttpError(409, 'STATE_CONFLICT', '该售前会话当前未被认领，无需释放')
    }
    if (logicalClosed) {
      throw stateConflict('该售前会话已关闭，无法释放接待')
    }
    if (conv.receptionStatus !== 'human_active') {
      throw new HttpError(409, 'STATE_CONFLICT', '该售前会话当前未被认领，无需释放')
    }
    if (!access.isActiveClaimant && !access.isOwner) {
      throw conversationActionForbidden('仅当前认领客服或店主可释放该售前会话接待')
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
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })
    const event = await appendPreSalesEvent(tx, conv.id, 'human_released', '客服已释放接待，等待其他人工接手', dbNow)
    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_human_release', dbNow)
    await notifyPreSalesMerchantSide(
      tx,
      { ...conv, receptionStatus: 'waiting_human', claimedByUserId: null },
      'presales.buyer_handoff_merchant',
      event.id,
      { actorUserId: actor.userId, everyone: true },
    )
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_released')
    csPreSalesEventsTotal.inc({ event: 'release', outcome: 'released' })
  })

  return readPostActionPreSalesResult(member, pointer.id, 'released')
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

  // M1 backwards-compatible canonical payload hash:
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

  let exactReplayDenied = false

  try {
    await prisma.$transaction(async (tx) => {
      // Canonical lock order: 3 SH -> 3.5 SH -> 4 SH -> 4.5 SH (all claim/auto-claim paths) -> 5 EX -> 6 SH -> 7 SH.
      await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
      await lockMerchantStaffShared(tx, member.merchantId)
      await lockMerchantRowShared(tx, member.merchantId)
      const actor = await assertActiveMerchantMemberWriteInTx(tx, member)
      await lockMerchantCsDutyShared(tx, member.merchantId, member.userId)
      await lockPreSalesConversationForUpdate(tx, pointer.id)

      const conv = await tx.preSalesConversation.findFirst({
        where: { id: pointer.id, ...memberPreSalesWhere(member) },
      })
      if (!conv) throw notFound('售前会话不存在')

      const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
      const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
      const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
      const logicalClosed = conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed'
      const access = evaluatePreSalesAccess(actor, conv, {
        sharedReadEnabled: csConfig.staffSharedReadEnabled,
        logicalClosed,
      })

      // Step 3: exact same-key + same-hash replay FIRST (never writes duplicate; 404 if lost access).
      const raced = await tx.preSalesMessage.findFirst({
        where: { authorUserId: actor.userId, requestKey },
        select: { id: true, conversationId: true, requestHash: true },
      })
      if (raced && raced.conversationId === conv.id && raced.requestHash === hash) {
        if (!access.canReadFullText) {
          exactReplayDenied = true
        }
        return
      }

      // Step 3: `!canDiscover` ALWAYS returns 404 BEFORE digest conflict / status / takeover!
      if (!access.canDiscover) throw notFound('售前会话不存在')
      // Step 4: strict-mode unclaimed queue -> 403 CONVERSATION_CLAIM_REQUIRED
      if (!access.canReadFullText) {
        throw conversationClaimRequired('严格模式下请先认领该售前会话后再回复')
      }
      // Step 5a: same key with different digest
      if (raced) throw idempotencyReused()
      // Step 5b: status check
      if (logicalClosed) {
        throw stateConflict('该售前会话已关闭，无法继续回复')
      }
      // Step 5c: takeover authorization
      if (takeover && !canForceTakeover(actor)) {
        throw conversationTakeoverForbidden('只有店主可以发起强制接管')
      }

      let performingOwnerTakeover = false
      let establishingNewClaim = false

      // Step 5d / 5f: reception ownership check
      if (access.isClaimedByOther) {
        if (!takeover) {
          throw alreadyClaimed('该售前会话已由其他客服认领，如需接管回复请由店主确认后操作')
        }
        performingOwnerTakeover = true
        establishingNewClaim = true
      } else if (!access.isActiveClaimant) {
        // Unclaimed pre-sales conversation: only owner may auto-claim on direct reply; ordinary staff must claim first.
        if (!access.isOwner) {
          throw conversationClaimRequired('请先认领该售前会话后再回复买家')
        }
        establishingNewClaim = true
      }

      if (performingOwnerTakeover && conv.claimedByUserId !== null) {
        await appendPreSalesEvent(tx, conv.id, 'owner_takeover', '店主已接管该售前会话', dbNow)
        await recordOwnerTakeoverAuditInTx(tx, {
          merchantId: actor.merchantId,
          actorUserId: actor.userId,
          channel: 'pre_sales',
          targetRef: conv.conversationNo,
          previousClaimantUserId: conv.claimedByUserId,
          nextClaimantUserId: actor.userId,
          now: dbNow,
        })
      }

      const message = await tx.preSalesMessage.create({
        data: {
          conversationId: conv.id,
          authorUserId: actor.userId,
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
      const nextClaimedAt = access.isActiveClaimant ? (conv.claimedAt ?? dbNow) : dbNow
      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: {
          ...(shouldSyncGrace
            ? { status: 'grace', graceCloseAt: logicalPeriod.effectiveGraceCloseAt }
            : {}),
          receptionStatus: 'human_active',
          claimedByUserId: actor.userId,
          claimedAt: nextClaimedAt,
          claimExpiresAt: null,
          lastHandledByUserId: actor.userId,
          lastHandledStaffId: actor.staffId,
          ...(establishingNewClaim ? { claimEpoch: { increment: 1 } } : {}),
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

  if (exactReplayDenied) {
    throw notFound('售前会话不存在')
  }
  return getMerchantPreSales(member, conversationNo)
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
    const actor = await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, ...memberPreSalesWhere(member) },
    })
    if (!conv) throw notFound('售前会话不存在')

    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    const logicalClosed = conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed'
    const access = evaluatePreSalesAccess(actor, conv, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
      logicalClosed,
    })

    if (!access.canDiscover) throw notFound('售前会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该售前会话后再关闭')
    }
    if (conv.status === 'closed') {
      if (access.isOwner || access.isTerminalHandler) return
      throw conversationActionForbidden('只有当前接待客服或店主可以关闭售前会话')
    }
    if (!logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
      throw stateConflict('该售前会话已因服务期收尾结束关闭')
    }
    if (!access.isActiveClaimant && !access.isOwner) {
      throw conversationActionForbidden('只有当前接待客服或店主可以关闭售前会话')
    }

    const nextLastHandledByUserId =
      conv.receptionStatus === 'human_active' && conv.claimedByUserId !== null
        ? conv.claimedByUserId
        : (conv.lastHandledByUserId ?? actor.userId)
    const nextLastHandledStaffId =
      conv.receptionStatus === 'human_active' && conv.claimedByUserId !== null
        ? conv.lastHandledStaffId
        : (conv.lastHandledByUserId !== null ? conv.lastHandledStaffId : actor.staffId)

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
        lastHandledByUserId: nextLastHandledByUserId,
        lastHandledStaffId: nextLastHandledStaffId,
        claimEpoch: { increment: 1 },
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })
    await appendPreSalesEvent(tx, conv.id, 'closed_by_merchant', '商家已关闭该售前会话', dbNow)
    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_close', dbNow)
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_closed')
  })

  return readPostActionPreSalesResult(member, pointer.id, 'closed')
}

export async function markMerchantPreSalesRead(
  member: MerchantMember,
  conversationNo: string,
  requestedLastReadMessageId: number,
  requestedPublicReceiptMessageId?: number,
  requestedPublicReceiptEpoch?: string,
) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, ...memberPreSalesWhere(member) },
    select: { id: true },
  })
  if (!pointer) throw notFound('售前会话不存在')

  const { result, pendingMetrics } = await prisma.$transaction(async (tx) => {
    const metrics: PendingCsSyncMetric[] = []
    // Canonical shared locks (Slot 2 -> 3 -> 3.5 -> 4 -> 5 SH -> 6 SH -> 7 SH) linearize against kill-switch,
    // shared-read toggle, staff revocation, ban, and concurrent claim/takeover.
    await lockCsReadReceiptsConfigShared(tx)
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockPreSalesConversationShared(tx, pointer.id)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })

    const conv = await tx.preSalesConversation.findUnique({
      where: { id: pointer.id },
      select: {
        id: true,
        merchantId: true,
        buyerUserId: true,
        servicePeriodGroupId: true,
        status: true,
        receptionStatus: true,
        claimedByUserId: true,
        lastHandledByUserId: true,
        lastHandledStaffId: true,
        claimEpoch: true,
      },
    })
    if (!conv || conv.merchantId !== actor.merchantId || conv.buyerUserId === actor.userId) {
      throw notFound('售前会话不存在')
    }

    const logicalState = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const access = evaluatePreSalesAccess(actor, conv, {
      sharedReadEnabled: csConfig.staffSharedReadEnabled,
      logicalClosed: !logicalState || logicalState.logicalStatus === 'closed',
    })
    if (!access.canDiscover) throw notFound('售前会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该售前会话后再标记已读')
    }

    const dbNow = await readDbClockTimestamp(tx)
    const latest = await tx.preSalesMessage.findFirst({
      where: { conversationId: conv.id },
      orderBy: { id: 'desc' },
      select: { id: true },
    })
    const clamped = Math.min(requestedLastReadMessageId, latest?.id ?? 0)
    const saved = await upsertReadCursorMonotonic(tx, {
      principalUserId: actor.userId,
      participantRole: 'merchant',
      conversationType: 'pre_sales',
      conversationId: conv.id,
      clampedLastReadMessageId: clamped,
      now: dbNow,
    })

    const receiptsEnabled = (await getSystemConfigValue('csReadReceiptsEnabled', tx)) === 1
    let publicReceiptMessageId: number | null = null
    let publicReceiptAdvanced = false

    // Bystander viewing NEVER advances public read receipts (returns null, 0 buyer sync).
    // Advancing public receipts ALSO requires non-empty exact-matching `publicReceiptEpoch` (R3-P1-01).
    if (receiptsEnabled && access.canEmitPublicReceipt) {
      if (
        requestedPublicReceiptMessageId !== undefined
        && requestedPublicReceiptMessageId <= saved.lastReadMessageId
      ) {
        if (isValidPublicReceiptEpoch(requestedPublicReceiptEpoch, access.publicReceiptEpoch)) {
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

  recordCsSyncMetrics(pendingMetrics)
  return result
}
