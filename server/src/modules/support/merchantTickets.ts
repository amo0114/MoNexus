import { Prisma } from '@prisma/client'
import {
  loadSupportMerchantListSummariesBatch,
  type MerchantSupportLastMessagePreview,
} from '../../lib/conversationListSummaries.js'
import { countSupportUnreadByTicketIds } from '../../lib/conversationReadState.js'
import {
  canForceTakeover,
  evaluateAfterSalesAccess,
  type ViewerAccess,
} from '../../lib/csAccessPolicy.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantCsDutyShared,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  lockSupportTicketShared,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { maskEmail } from '../../lib/email.js'
import {
  alreadyClaimed,
  badRequest,
  conflict,
  conversationActionForbidden,
  conversationClaimRequired,
  conversationTakeoverForbidden,
  dutyStatusNotActive,
  HttpError,
  notFound,
  stateConflict,
} from '../../lib/httpError.js'
import { csSupportEventsTotal } from '../../lib/metrics.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
import { readMerchantCsConfig } from '../merchantCustomerService/index.js'
import {
  discardUnrecorded,
  discardUploadsOnPreCommitError,
  recordAttachments,
  uploadImages,
  type ValidImage,
} from './attachments.js'
import { escalateInTx } from './conversations.js'
import {
  appendEvent,
  autoCloseAt,
  contentHash,
  emitSupportTicketCsSyncInTx,
  idempotencyReused,
  lockTicket,
  notifySupport,
  touchInternalData,
  touchVisibleData,
  type Tx,
} from './core.js'
import { readMemberDutyState } from './csDutyState.js'
import { recordOwnerTakeoverAuditInTx } from './csTeamPolicy.js'
import {
  assertActiveMerchantMemberReadInTx,
  assertActiveMerchantMemberWriteInTx,
  notifyMerchantSide,
  type MerchantMember,
  type VerifiedMerchantMemberTx,
} from './merchantMembers.js'
import type { merchantListQuerySchema, TicketStatus } from './schema.js'
import type { z } from 'zod'

// Summary only: delivery content and files never reach the merchant-side conversation view.
const ORDER_SUMMARY = {
  select: {
    id: true, orderNo: true, productNameSnapshot: true, offerNameSnapshot: true, status: true,
    deliveryModeSnapshot: true, createdAt: true, price: true,
  },
} as const
const INCLUDE = {
  order: ORDER_SUMMARY,
  requester: { select: { email: true, nickname: true } },
  assignee: { select: { id: true, nickname: true } },
  claimedBy: { select: { id: true, nickname: true } },
} satisfies Prisma.SupportTicketInclude
type Row = Prisma.SupportTicketGetPayload<{ include: typeof INCLUDE }>

export type MerchantTicketRedactedAction =
  | 'released'
  | 'reassigned'
  | 'resolved'
  | 'closed'
  | 'escalated'

/** A member never handles a conversation they opened as a buyer of the same shop. */
function memberWhere(member: Pick<MerchantMember, 'merchantId' | 'userId'>): Prisma.SupportTicketWhereInput {
  return { merchantId: member.merchantId, channel: 'merchant', requesterUserId: { not: member.userId } }
}

/**
 * Single Prisma `WhereInput` matching `evaluateAfterSalesAccess(...).canDiscover` for list & unread-summary.
 */
export function afterSalesDiscoverableWhere(
  member: Pick<MerchantMember, 'merchantId' | 'userId' | 'memberRole' | 'staffId'>,
  sharedReadEnabled: boolean,
): Prisma.SupportTicketWhereInput {
  const base = memberWhere(member)
  if (member.memberRole === 'owner' || sharedReadEnabled) {
    return base
  }
  const staffBranches: Prisma.SupportTicketWhereInput[] = [
    // Currently active receptionist
    { receptionStatus: 'human_active', claimedByUserId: member.userId },
    // Unclaimed active queue (strictly excludes `resolved` and `closed`)
    {
      status: { in: ['open', 'waiting_requester'] },
      OR: [{ receptionStatus: { not: 'human_active' } }, { claimedByUserId: null }],
    },
  ]
  if (member.staffId !== null) {
    staffBranches.push(
      // Current-tenure business assignee
      { assigneeUserId: member.userId, assigneeStaffId: member.staffId },
      // Current-tenure terminal handler
      { status: { in: ['resolved', 'closed'] }, lastHandledByUserId: member.userId, lastHandledStaffId: member.staffId },
    )
  }
  return { AND: [base, { OR: staffBranches }] }
}

function serializeItem(
  t: Row,
  now = new Date(),
  unreadCount?: number,
  viewerAccess?: ViewerAccess,
  lastMessage?: MerchantSupportLastMessagePreview | null,
) {
  return {
    ticketNo: t.ticketNo,
    category: t.category,
    subject: t.subject,
    status: t.status,
    order: t.order,
    buyer: { email: maskEmail(t.requester.email), nickname: t.requester.nickname },
    assignee: t.assignee,
    receptionStatus: t.receptionStatus,
    claimedBy: t.claimedBy,
    claimedAt: t.claimedAt,
    claimExpiresAt: t.claimExpiresAt,
    escalatedAt: t.escalatedAt,
    firstResponseDueAt: t.firstResponseDueAt,
    firstRespondedAt: t.firstRespondedAt,
    overdue: t.status !== 'closed' && !t.firstRespondedAt && t.firstResponseDueAt < now,
    createdAt: t.createdAt,
    lastActivityAt: t.lastActivityAt,
    resolvedAt: t.resolvedAt,
    autoCloseAt: t.status === 'resolved' ? autoCloseAt(t.resolvedAt) : null,
    closedAt: t.closedAt,
    ...(unreadCount !== undefined ? { unreadCount } : {}),
    ...(viewerAccess !== undefined ? { viewerAccess } : {}),
    ...(lastMessage !== undefined ? { lastMessage } : {}),
  }
}

export async function listForMember(member: MerchantMember, query: z.infer<typeof merchantListQuerySchema>) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  return prisma.$transaction(async (tx) => {
    // Linearize list authorization against concurrent revokeStaff and updateSharedRead (Slot 3.5 EX).
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const discoverable = afterSalesDiscoverableWhere(actor, csConfig.staffSharedReadEnabled)
    const views: Record<typeof query.view, Prisma.SupportTicketWhereInput> = {
      active: { status: { not: 'closed' } },
      waiting_human: { status: { in: ['open', 'waiting_requester'] }, receptionStatus: 'waiting_human' },
      claimed_by_me: { status: { not: 'closed' }, receptionStatus: 'human_active', claimedByUserId: actor.userId },
      mine: {
        status: { not: 'closed' },
        assigneeUserId: actor.userId,
        ...(actor.memberRole === 'staff' && actor.staffId !== null ? { assigneeStaffId: actor.staffId } : {}),
      },
      unassigned: { status: { not: 'closed' }, assigneeUserId: null },
      escalated: { status: { not: 'closed' }, escalatedAt: { not: null } },
      closed: { status: 'closed' },
      all: {},
    }
    const where = { AND: [discoverable, views[query.view]] }
    const [items, total, dbNow] = await Promise.all([
      tx.supportTicket.findMany({
        where,
        include: INCLUDE,
        orderBy: query.view === 'closed' || query.view === 'all'
          ? [{ lastActivityAt: 'desc' }, { id: 'desc' }]
          : [{ firstResponseDueAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      tx.supportTicket.count({ where }),
      readDbClockTimestamp(tx),
    ])
    const itemIds = items.map((t) => t.id)
    const [unreadMap, summaryMap] = await Promise.all([
      countSupportUnreadByTicketIds(tx, actor.userId, 'merchant', itemIds),
      loadSupportMerchantListSummariesBatch(tx, {
        ticketIds: itemIds,
        actor,
        sharedReadEnabled: csConfig.staffSharedReadEnabled,
      }),
    ])
    const serializedItems: ReturnType<typeof serializeItem>[] = []
    let droppedUndiscoverable = 0
    for (const t of items) {
      const initialAccess = evaluateAfterSalesAccess(actor, t, { sharedReadEnabled: csConfig.staffSharedReadEnabled })
      const summary = summaryMap.get(t.id)
      const liveAuth = summary?.liveAuth
      if (!liveAuth) {
        droppedUndiscoverable += 1
        continue
      }
      const liveRow: Row = {
        ...t,
        status: liveAuth.status,
        receptionStatus: liveAuth.receptionStatus,
        claimedByUserId: liveAuth.claimedByUserId,
        claimedBy: liveAuth.claimedByUserId === t.claimedByUserId ? t.claimedBy : null,
        assigneeUserId: liveAuth.assigneeUserId,
        assigneeStaffId: liveAuth.assigneeStaffId,
        assignee: liveAuth.assigneeUserId === t.assigneeUserId ? t.assignee : null,
        assignmentEpoch: liveAuth.assignmentEpoch,
        lastHandledByUserId: liveAuth.lastHandledByUserId,
        lastHandledStaffId: liveAuth.lastHandledStaffId,
        claimEpoch: liveAuth.claimEpoch,
        escalatedAt: liveAuth.escalatedAt,
      }
      // P0-04: evaluate viewerAccess strictly from the same MVCC snapshot as the LATERAL preview.
      const liveAccess = evaluateAfterSalesAccess(actor, liveRow, { sharedReadEnabled: csConfig.staffSharedReadEnabled })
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
        serializeItem(liveRow, dbNow, unreadMap.get(t.id) ?? 0, effectiveViewerAccess, lastMessage),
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

async function memberTicketId(member: MerchantMember, ticketNo: string, db: Tx | typeof prisma = prisma) {
  const ticket = await db.supportTicket.findFirst({ where: { ticketNo, ...memberWhere(member) }, select: { id: true } })
  if (!ticket) throw notFound('会话不存在')
  return ticket.id
}

async function serializeTicketDetailInTx(
  tx: Tx,
  actor: VerifiedMerchantMemberTx,
  ticket: Row,
  viewerAccess: ViewerAccess,
  afterMessageId?: number,
) {
  // Platform internal notes are excluded by the query itself.
  const [messages, unreadMap, receiptsEnabled, dbNow] = await Promise.all([
    tx.supportTicketMessage.findMany({
      where: {
        ticketId: ticket.id,
        visibility: { in: ['public', 'merchant_internal'] },
        ...(afterMessageId != null ? { id: { gt: afterMessageId } } : {}),
      },
      include: {
        attachments: { select: { id: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
        author: { select: { id: true, nickname: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    countSupportUnreadByTicketIds(tx, actor.userId, 'merchant', [ticket.id]),
    getSystemConfigValue('csReadReceiptsEnabled', tx),
    readDbClockTimestamp(tx),
  ])
  return {
    accessState: 'full' as const,
    ...serializeItem(ticket, dbNow, unreadMap.get(ticket.id) ?? 0, viewerAccess),
    receiptEffectiveAt: receiptsEnabled === 1 ? CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT.toISOString() : null,
    messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      visibility: m.visibility,
      senderType: m.senderType,
      author: m.authorUserId === ticket.requesterUserId
        ? 'buyer'
        : m.authorRole === 'admin' ? 'platform' : m.authorRole === 'system' ? 'system' : 'merchant',
      // Colleagues are named by nickname only; AI replies identify as AI; platform stays anonymous.
      authorName: m.authorRole === 'merchant'
        ? m.senderType === 'ai'
          ? 'AI 客服'
          : m.author?.nickname ?? `成员 #${m.authorUserId}`
        : null,
      body: m.body,
      eventCode: m.eventCode,
      aiDisclosureVersion: m.aiDisclosureVersion,
      knowledgeVersionId: m.knowledgeVersionId,
      citedKnowledgeItemIds: m.citedKnowledgeItemIds,
      createdAt: m.createdAt,
      attachments: m.attachments,
    })),
  }
}

/**
 * Linearizable full-text / incremental detail read (P0-02):
 * Holds Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH (SupportTicket FOR SHARE) -> 6 SH (MerchantCsConfig FOR SHARE)
 * so disabling shared-read or staff revocation (`Slot 3.5 EX`) and claim/takeover (`Slot 5 EX`)
 * strictly linearize with reads and `?afterMessageId` incremental polls.
 */
export async function getForMember(member: MerchantMember, ticketNo: string, afterMessageId?: number) {
  const id = await memberTicketId(member, ticketNo)
  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockSupportTicketShared(tx, id)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const ticket = await tx.supportTicket.findUnique({ where: { id }, include: INCLUDE })
    if (
      !ticket
      || ticket.merchantId !== actor.merchantId
      || ticket.channel !== 'merchant'
      || ticket.requesterUserId === actor.userId
    ) {
      throw notFound('会话不存在')
    }
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled: csConfig.staffSharedReadEnabled })
    if (!access.canDiscover) throw notFound('会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该售后会话后再查看全文')
    }
    return serializeTicketDetailInTx(tx, actor, ticket, access.viewerAccess, afterMessageId)
  })
}

/**
 * Safe post-commit readback for ALL merchant mutations (P0-03 & P1-04):
 * - Returns `accessState: 'full'` with full detail when caller still holds full-text access.
 * - Returns `accessState: 'redacted_after_action'` (explicitly OMITTING `messages`) when
 *   caller lost full-text access due to their own committed action (e.g., strict-mode `release`
 *   or `assign` reassign/unassign).
 */
async function readPostActionTicketResult(
  member: MerchantMember,
  ticketId: number,
  action: MerchantTicketRedactedAction,
) {
  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockSupportTicketShared(tx, ticketId)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const ticket = await tx.supportTicket.findUnique({ where: { id: ticketId }, include: INCLUDE })
    if (
      !ticket
      || ticket.merchantId !== actor.merchantId
      || ticket.channel !== 'merchant'
      || ticket.requesterUserId === actor.userId
    ) {
      throw notFound('会话不存在')
    }
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled: csConfig.staffSharedReadEnabled })
    if (access.canReadFullText) {
      return serializeTicketDetailInTx(tx, actor, ticket, access.viewerAccess)
    }
    return {
      accessState: 'redacted_after_action' as const,
      action,
      ticketNo: ticket.ticketNo,
      status: ticket.status,
      receptionStatus: ticket.receptionStatus,
      viewerAccess: access.viewerAccess,
    }
  })
}

/**
 * Linearizable attachment authorization (P0-02):
 * Authorizes & resolves attachment storage metadata inside Slot 3 SH -> 3.5 SH -> 4 SH -> 5 SH -> 6 SH,
 * then commits BEFORE the caller performs object-storage network I/O (never holds DB locks across I/O).
 */
export async function findMemberAttachment(member: MerchantMember, ticketNo: string, attachmentId: number) {
  const pointer = await prisma.supportTicketAttachment.findFirst({
    where: {
      id: attachmentId,
      ticket: { ticketNo, ...memberWhere(member) },
      message: { visibility: { in: ['public', 'merchant_internal'] } },
    },
    select: { id: true, ticketId: true },
  })
  if (!pointer) throw notFound('附件不存在')

  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberReadInTx(tx, member)
    await lockSupportTicketShared(tx, pointer.ticketId)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const ticket = await tx.supportTicket.findUnique({ where: { id: pointer.ticketId } })
    if (!ticket) throw notFound('附件不存在')
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled: csConfig.staffSharedReadEnabled })
    // Attachments always return 404 when caller lacks full-text access (including unclaimed strict queue).
    if (!access.canReadFullText) throw notFound('附件不存在')
    const attachment = await tx.supportTicketAttachment.findFirst({
      where: {
        id: pointer.id,
        ticketId: ticket.id,
        message: { visibility: { in: ['public', 'merchant_internal'] } },
      },
      include: { storedObject: { select: { providerConfigId: true } } },
    })
    if (!attachment) throw notFound('附件不存在')
    return attachment
  })
}

type WriteTxContext = {
  tx: Tx
  actor: VerifiedMerchantMemberTx
  ticket: Awaited<ReturnType<typeof lockTicket>>
  sharedReadEnabled: boolean
}

/**
 * Runs one member write transaction on the locked conversation of this shop.
 * Canonical lock order:
 *   Slot 3 (account governance SH ASC) -> Slot 3.5 (merchant-staff SH) ->
 *   Slot 4 (Merchant SH) -> live membership/bans/capabilities ->
 *   [optional Slot 4.5 SH (merchant-cs-duty, required for ALL claim/auto-claim paths)] ->
 *   Slot 5 (SupportTicket EX) -> Slot 6 (MerchantCsConfig SH) -> Slot 8 (CustomerServiceAiTask EX).
 */
async function runMemberWriteTx<T>(
  member: MerchantMember,
  ticketId: number,
  options: { lockDutyShare?: boolean },
  run: (ctx: WriteTxContext) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberWriteInTx(tx, member)
    if (options.lockDutyShare) {
      await lockMerchantCsDutyShared(tx, member.merchantId, member.userId)
    }
    const ticket = await lockTicket(tx, ticketId)
    if (
      ticket.merchantId !== actor.merchantId
      || ticket.channel !== 'merchant'
      || ticket.requesterUserId === actor.userId
    ) {
      throw notFound('会话不存在')
    }
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    return run({ tx, actor, ticket, sharedReadEnabled: csConfig.staffSharedReadEnabled })
  })
}

function assertNotEscalated(ticket: { escalatedAt: Date | null }) {
  if (ticket.escalatedAt) throw stateConflict('平台已介入，结案由平台处理')
}

function assertStatus(ticket: { status: string }, allowed: readonly TicketStatus[], message: string) {
  if (ticket.status === 'closed') throw stateConflict('工单已关闭，如有新问题请新建工单')
  if (!allowed.includes(ticket.status as TicketStatus)) throw stateConflict(message)
}

function resolveTerminalLastHandled(
  ticket: {
    receptionStatus: string
    claimedByUserId: number | null
    lastHandledByUserId: number | null
    lastHandledStaffId: number | null
  },
  actor: Pick<VerifiedMerchantMemberTx, 'userId' | 'staffId'>,
): { lastHandledByUserId: number | null; lastHandledStaffId: number | null } {
  if (ticket.receptionStatus === 'human_active' && ticket.claimedByUserId !== null) {
    return {
      lastHandledByUserId: ticket.claimedByUserId,
      lastHandledStaffId: ticket.lastHandledStaffId,
    }
  }
  if (ticket.lastHandledByUserId !== null) {
    return {
      lastHandledByUserId: ticket.lastHandledByUserId,
      lastHandledStaffId: ticket.lastHandledStaffId,
    }
  }
  return {
    lastHandledByUserId: actor.userId,
    lastHandledStaffId: actor.staffId,
  }
}

export async function replyAsMember(
  member: MerchantMember,
  ticketNo: string,
  input: { body: string; internal: boolean; takeover?: boolean },
  images: ValidImage[],
  requestKey: string,
) {
  const takeover = input.takeover === true
  if (input.internal && takeover) {
    throw badRequest('内部备注不支持强制接管，请使用公开回复进行接管')
  }
  const ticketId = await memberTicketId(member, ticketNo)
  // M1 backwards-compatible payload hash preserving exact legacy field order & image digests:
  // omit `takeover` unless explicitly `true` so M1 historical == M3a omitted == M3a `false`/`"false"`.
  const legacyPayload = {
    ticketNo,
    body: input.body,
    internal: input.internal,
    images: images.map((i) => i.sha256),
  }
  const hash = contentHash({
    ...legacyPayload,
    ...(takeover ? { takeover: true } : {}),
  })

  // Fast pre-upload check: handle exact replay OR reject hidden/unauthorized callers before touching object storage.
  const preCheck = await prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    const actor = await assertActiveMerchantMemberWriteInTx(tx, member)
    await lockSupportTicketShared(tx, ticketId)
    const csConfig = await readMerchantCsConfig(tx, member.merchantId, { lockShare: true })
    const ticket = await tx.supportTicket.findUnique({ where: { id: ticketId }, include: INCLUDE })
    if (
      !ticket
      || ticket.merchantId !== actor.merchantId
      || ticket.channel !== 'merchant'
      || ticket.requesterUserId === actor.userId
    ) {
      throw notFound('会话不存在')
    }
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled: csConfig.staffSharedReadEnabled })
    const prior = await tx.supportTicketMessage.findUnique({
      where: { authorUserId_requestKey: { authorUserId: actor.userId, requestKey } },
    })
    // Step 3: exact same-key+same-hash replay NEVER writes duplicate; 200 if still full-text, 404 if lost access.
    if (prior && prior.ticketId === ticket.id && prior.requestHash === hash) {
      if (!access.canReadFullText) throw notFound('会话不存在')
      return { exactReplayDetail: await serializeTicketDetailInTx(tx, actor, ticket, access.viewerAccess) }
    }
    // Step 3: `!canDiscover` ALWAYS returns 404 BEFORE digest conflict / status / takeover / upload!
    if (!access.canDiscover) throw notFound('会话不存在')
    // Step 4: strict-mode unclaimed queue -> 403 CONVERSATION_CLAIM_REQUIRED before upload!
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该售后会话后再回复')
    }
    // Step 5a: digest conflict when caller has full-text visibility.
    if (prior) throw idempotencyReused()
    return { exactReplayDetail: null }
  })
  if (preCheck.exactReplayDetail) {
    return preCheck.exactReplayDetail
  }

  const uploads = await uploadImages(images)
  let exactReplayDetail: Awaited<ReturnType<typeof serializeTicketDetailInTx>> | null = null
  try {
    await runMemberWriteTx(member, ticketId, { lockDutyShare: !input.internal }, async ({ tx, actor, ticket, sharedReadEnabled }) => {
      const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
      const raced = await tx.supportTicketMessage.findUnique({
        where: { authorUserId_requestKey: { authorUserId: actor.userId, requestKey } },
      })
      // Step 3: exact replay guard FIRST — lost full-text access MUST return 404 (not 403),
      // while authorized exact replay serializes in-tx and discards unreferenced duplicate blobs.
      if (raced && raced.ticketId === ticket.id && raced.requestHash === hash) {
        if (!access.canReadFullText) {
          throw notFound('会话不存在')
        }
        const fullTicket = await tx.supportTicket.findUnique({ where: { id: ticket.id }, include: INCLUDE })
        if (!fullTicket) throw notFound('会话不存在')
        exactReplayDetail = await serializeTicketDetailInTx(tx, actor, fullTicket, access.viewerAccess)
        return
      }
      if (!access.canDiscover) throw notFound('会话不存在')
      // Step 4: strict-mode unclaimed queue
      if (!access.canReadFullText) {
        throw conversationClaimRequired('严格模式下请先认领该售后会话后再回复')
      }
      // Step 5a: same key with different digest
      if (raced) throw idempotencyReused()
      // Step 5b: status check
      if (input.internal) assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能备注')
      else assertStatus(ticket, ['open', 'waiting_requester'], '已解决的会话不能再公开回复')

      const now = await readDbClockTimestamp(tx)

      // Step 5c: takeover authorization
      if (takeover && !canForceTakeover(actor)) {
        throw conversationTakeoverForbidden('只有店主可以发起强制接管')
      }

      let performingOwnerTakeover = false
      let establishingNewClaim = false

      if (input.internal) {
        // Internal notes: owner ∪ activeClaimant ∪ businessAssignee; never modifies claim/epoch.
        if (!access.canPostInternalNote) {
          throw conversationActionForbidden('旁观只读视角无权发布店内内部备注')
        }
      } else {
        // Step 5d: reception claimant conflict
        if (access.isClaimedByOther) {
          if (takeover) {
            performingOwnerTakeover = true
            establishingNewClaim = true
          } else {
            throw alreadyClaimed('该售后会话已由其他客服认领，如需接管回复请由店主确认后操作')
          }
        } else if (!access.isActiveClaimant) {
          // Step 5f: unclaimed ticket — owner or current-tenure business assignee may direct-reply & auto-claim
          // (exempt from `offline` duty check to preserve pre-migration assigned reply rights).
          if (!access.isOwner && !access.isBusinessAssignee) {
            throw conversationClaimRequired('请先认领该售后会话后再公开回复买家')
          }
          establishingNewClaim = true
        }
      }

      if (performingOwnerTakeover && ticket.claimedByUserId !== null) {
        await appendEvent(tx, ticket.id, 'owner_takeover', '店主已接管该售后会话', 'merchant_internal', now)
        await recordOwnerTakeoverAuditInTx(tx, {
          merchantId: actor.merchantId,
          actorUserId: actor.userId,
          channel: 'after_sales',
          targetRef: ticket.ticketNo,
          previousClaimantUserId: ticket.claimedByUserId,
          nextClaimantUserId: actor.userId,
          now,
        })
      }

      const message = await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorUserId: actor.userId,
          authorRole: 'merchant',
          senderType: 'human',
          kind: 'message',
          visibility: input.internal ? 'merchant_internal' : 'public',
          body: input.body,
          requestKey,
          requestHash: hash,
          createdAt: now,
        },
      })
      await recordAttachments(tx, ticket.id, message.id, uploads)
      const nextClaimedAt = access.isActiveClaimant ? (ticket.claimedAt ?? now) : now
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: input.internal
          ? touchInternalData(now)
          : {
              ...touchVisibleData(now),
              status: 'waiting_requester',
              firstRespondedAt: ticket.firstRespondedAt ?? now,
              receptionStatus: 'human_active',
              claimedByUserId: actor.userId,
              claimedAt: nextClaimedAt,
              // Human public reply clears idle timeout.
              claimExpiresAt: null,
              lastHandledByUserId: actor.userId,
              lastHandledStaffId: actor.staffId,
              ...(establishingNewClaim ? { claimEpoch: { increment: 1 } } : {}),
              clarifyConsecutive: 0,
            },
      })
      if (!input.internal) {
        await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_human_reply', now)
        await notifySupport(tx, ticket, 'support.merchant_replied_requester', { userId: ticket.requesterUserId, role: 'user' }, message.id)
      }
      await emitSupportTicketCsSyncInTx(tx, ticket, input.internal ? 'support_merchant_note' : 'support_merchant_reply')
    })
  } catch (err) {
    await discardUploadsOnPreCommitError(uploads, err)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw idempotencyReused()
    throw err
  }
  await discardUnrecorded(uploads)

  if (exactReplayDetail) {
    return exactReplayDetail
  }
  return getForMember(member, ticketNo)
}

/**
 * Claim human reception (decoupled from `assigneeUserId`) with unified 6-step precedence,
 * `Slot 4.5 SH` PG duty-status enforcement, terminal `resolved` claim ban, and takeover audit.
 */
export async function claimAsMember(member: MerchantMember, ticketNo: string, takeover = false) {
  const ticketId = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, ticketId, { lockDutyShare: true }, async ({ tx, actor, ticket, sharedReadEnabled }) => {
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
    // Step 3: strict-mode hidden (or lost queue race to colleague) ALWAYS returns 404!
    if (!access.canDiscover) throw notFound('会话不存在')

    // Step 5b: strictly disallow claiming `resolved` or `closed` (P1-03).
    assertStatus(ticket, ['open', 'waiting_requester'], '工单已解决或已关闭，无需认领；买家追加回复重开后可再次认领')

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
        throw alreadyClaimed('该售后会话已由其他客服认领，如需强制接管请由店主确认后操作')
      }
    } else if (!access.isOwner && !access.isBusinessAssignee) {
      // Step 5e: ordinary non-assignee staff claiming an unclaimed active ticket requires `dutyStatus === 'active'`.
      const duty = await readMemberDutyState(tx, actor)
      if (duty.dutyStatus !== 'active') {
        throw dutyStatusNotActive()
      }
    }

    const now = await readDbClockTimestamp(tx)
    let hasUnansweredBuyerMessage = false
    if (ticket.latestBuyerMessageId != null) {
      const humanReplyAfter = await tx.supportTicketMessage.findFirst({
        where: {
          ticketId: ticket.id,
          kind: 'message',
          visibility: 'public',
          authorRole: { in: ['merchant', 'admin'] },
          senderType: 'human',
          id: { gt: ticket.latestBuyerMessageId },
        },
        select: { id: true },
      })
      hasUnansweredBuyerMessage = !humanReplyAfter
    } else {
      const latestPublic = await tx.supportTicketMessage.findFirst({
        where: { ticketId: ticket.id, kind: 'message', visibility: 'public' },
        orderBy: { id: 'desc' },
        select: { authorUserId: true },
      })
      hasUnansweredBuyerMessage = latestPublic?.authorUserId === ticket.requesterUserId
    }

    const idleTimeoutMin = await getSystemConfigValue('csReceptionIdleTimeoutMin', tx)
    const claimExpiresAt = hasUnansweredBuyerMessage
      ? new Date(now.getTime() + idleTimeoutMin * 60_000)
      : null

    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        ...touchInternalData(now),
        receptionStatus: 'human_active',
        claimedByUserId: actor.userId,
        claimedAt: now,
        claimExpiresAt,
        lastHandledByUserId: actor.userId,
        lastHandledStaffId: actor.staffId,
        claimEpoch: { increment: 1 },
        clarifyConsecutive: 0,
      },
    })
    if (access.isClaimedByOther && takeover && ticket.claimedByUserId !== null) {
      await appendEvent(tx, ticket.id, 'owner_takeover', '店主已接管该售后会话', 'merchant_internal', now)
      await recordOwnerTakeoverAuditInTx(tx, {
        merchantId: actor.merchantId,
        actorUserId: actor.userId,
        channel: 'after_sales',
        targetRef: ticket.ticketNo,
        previousClaimantUserId: ticket.claimedByUserId,
        nextClaimantUserId: actor.userId,
        now,
      })
    }
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_human_claim', now)
    await emitSupportTicketCsSyncInTx(tx, ticket, access.isClaimedByOther && takeover ? 'support_owner_takeover' : 'support_claimed')
    csSupportEventsTotal.inc({ event: 'claim', outcome: access.isClaimedByOther && takeover ? 'takeover' : 'claimed' })
  })

  return getForMember(member, ticketNo)
}

/** Release human reception back to `waiting_human`; returns safe `redacted_after_action` if caller loses access. */
export async function releaseAsMember(member: MerchantMember, ticketNo: string) {
  const ticketId = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, ticketId, {}, async ({ tx, actor, ticket, sharedReadEnabled }) => {
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
    if (!access.canDiscover) throw notFound('会话不存在')
    // Step 4: unclaimed strict queue -> 409 STATE_CONFLICT (never leak full text via release)
    if (!access.canReadFullText) {
      throw new HttpError(409, 'STATE_CONFLICT', '该会话当前未被认领，无需释放')
    }
    // Allows releasing pre-migration legacy `resolved + human_active` too
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能释放接待')
    if (ticket.receptionStatus !== 'human_active') {
      throw new HttpError(409, 'STATE_CONFLICT', '该会话当前未被认领，无需释放')
    }
    if (!access.isActiveClaimant && !access.isOwner) {
      throw conversationActionForbidden('仅当前认领客服或店主可释放该售后会话接待')
    }
    const now = await readDbClockTimestamp(tx)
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
      '客服已释放接待，等待其他人工接手',
      'merchant_internal',
      now,
    )
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_human_release', now)
    await notifyMerchantSide(tx, { ...ticket, receptionStatus: 'waiting_human', claimedByUserId: null }, 'support.buyer_handoff_merchant', event.id, {
      actorUserId: actor.userId,
      everyone: true,
    })
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_released')
    csSupportEventsTotal.inc({ event: 'release', outcome: 'released' })
  })

  return readPostActionTicketResult(member, ticketId, 'released')
}

export async function assignAsMember(member: MerchantMember, ticketNo: string, assigneeUserId: number | null) {
  const ticketId = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, ticketId, {}, async ({ tx, actor, ticket, sharedReadEnabled }) => {
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
    if (!access.canDiscover) throw notFound('会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该会话后再分派处理人')
    }
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能分派')
    if (!access.canAssign) {
      throw conversationActionForbidden('只有店主、当前业务负责人或未分派时的接待客服可以分派处理人')
    }

    let nextAssigneeStaffId: number | null = null
    if (assigneeUserId !== null) {
      if (assigneeUserId === ticket.requesterUserId) {
        throw conflict('只能分派给本店的店主或客服')
      }
      if (assigneeUserId === actor.ownerUserId) {
        nextAssigneeStaffId = null
      } else {
        // Protected by Slot 3.5 SH: guarantees active staff row is serialized against concurrent revokeStaff.
        const targetStaff = await tx.merchantStaff.findFirst({
          where: { merchantId: actor.merchantId, userId: assigneeUserId, status: 'active' },
          select: { id: true },
        })
        if (!targetStaff) {
          throw conflict('只能分派给本店的店主或客服')
        }
        nextAssigneeStaffId = targetStaff.id
      }
    }

    const assignmentChanged =
      ticket.assigneeUserId !== assigneeUserId || ticket.assigneeStaffId !== nextAssigneeStaffId
    const now = await readDbClockTimestamp(tx)
    const event = await appendEvent(
      tx,
      ticket.id,
      'assigned',
      assigneeUserId === null ? '已取消分派' : '已分派处理人',
      'merchant_internal',
      now,
    )
    // Deliberately does NOT modify receptionStatus / claimedByUserId / claimEpoch (claim != assign).
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        ...touchInternalData(now),
        assigneeUserId,
        assigneeStaffId: nextAssigneeStaffId,
        ...(assignmentChanged ? { assignmentEpoch: { increment: 1 } } : {}),
      },
    })
    if (assigneeUserId !== null && assigneeUserId !== actor.userId) {
      await notifySupport(tx, ticket, 'support.assigned_merchant', { userId: assigneeUserId, role: 'merchant' }, event.id)
    }
    await emitSupportTicketCsSyncInTx(tx, { ...ticket, assigneeUserId }, 'support_assigned')
  })

  return readPostActionTicketResult(member, ticketId, 'reassigned')
}

export async function resolveAsMember(member: MerchantMember, ticketNo: string, note: string | undefined) {
  const ticketId = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, ticketId, {}, async ({ tx, actor, ticket, sharedReadEnabled }) => {
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
    if (!access.canDiscover) throw notFound('会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该会话后再标记已解决')
    }
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester'], '当前状态不能标记为已解决')
    // Step 5d BEFORE Step 5g (design.md §2.2): sending a public note while another
    // colleague is actively handling (`isClaimedByOther`) MUST return 409 ALREADY_CLAIMED
    // regardless of whether caller holds `canResolve`.
    const trimmedNote = note?.trim() ?? ''
    if (trimmedNote.length > 0 && access.isClaimedByOther) {
      throw alreadyClaimed('当前有其他客服正在接待该会话，不能借解决接口附带公开消息；请先沟通释放或省略附言解决')
    }
    if (!access.canResolve) {
      throw conversationActionForbidden('只有店主、当前业务负责人或未分派时的接待客服可以标记已解决')
    }

    const now = await readDbClockTimestamp(tx)
    if (trimmedNote.length > 0) {
      await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorUserId: actor.userId,
          authorRole: 'merchant',
          senderType: 'human',
          kind: 'message',
          visibility: 'public',
          body: trimmedNote,
          createdAt: now,
        },
      })
    }
    const event = await appendEvent(tx, ticket.id, 'resolved', '商家已标记为已解决，3 天内无回复将自动关闭', 'public', now)
    const terminalHandled = resolveTerminalLastHandled(ticket, actor)
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        ...touchVisibleData(now),
        status: 'resolved',
        resolvedAt: now,
        firstRespondedAt: ticket.firstRespondedAt ?? now,
        receptionStatus: ticket.receptionStatus === 'human_active' ? 'waiting_human' : ticket.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastHandledByUserId: terminalHandled.lastHandledByUserId,
        lastHandledStaffId: terminalHandled.lastHandledStaffId,
        claimEpoch: { increment: 1 },
        clarifyConsecutive: 0,
      },
    })
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_resolve', now)
    await notifySupport(tx, ticket, 'support.resolved_requester', { userId: ticket.requesterUserId, role: 'user' }, event.id)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_resolved')
  })

  return readPostActionTicketResult(member, ticketId, 'resolved')
}

export async function closeAsMember(member: MerchantMember, ticketNo: string, reason: string) {
  const ticketId = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, ticketId, {}, async ({ tx, actor, ticket, sharedReadEnabled }) => {
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
    if (!access.canDiscover) throw notFound('会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该会话后再关闭')
    }
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能关闭')
    if (!access.canClose) {
      throw conversationActionForbidden('只有店主、当前业务负责人或未分派时的接待客服可以关闭该售后会话')
    }
    const now = await readDbClockTimestamp(tx)
    await tx.supportTicketMessage.create({
      data: {
        ticketId: ticket.id,
        authorUserId: actor.userId,
        authorRole: 'merchant',
        senderType: 'human',
        kind: 'message',
        visibility: 'merchant_internal',
        body: `关闭原因：${reason}`,
        createdAt: now,
      },
    })
    await appendEvent(tx, ticket.id, 'closed_by_merchant', '商家已关闭该会话', 'public', now)
    const terminalHandled = resolveTerminalLastHandled(ticket, actor)
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        ...touchVisibleData(now),
        status: 'closed',
        closedAt: now,
        closeReason: 'merchant_closed',
        receptionStatus: ticket.receptionStatus === 'human_active' ? 'waiting_human' : ticket.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastHandledByUserId: terminalHandled.lastHandledByUserId,
        lastHandledStaffId: terminalHandled.lastHandledStaffId,
        claimEpoch: { increment: 1 },
        clarifyConsecutive: 0,
      },
    })
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_close', now)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_closed')
  })

  return readPostActionTicketResult(member, ticketId, 'closed')
}

export async function escalateAsMember(member: MerchantMember, ticketNo: string) {
  const ticketId = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, ticketId, {}, async ({ tx, actor, ticket, sharedReadEnabled }) => {
    const access = evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled })
    if (!access.canDiscover) throw notFound('会话不存在')
    if (!access.canReadFullText) {
      throw conversationClaimRequired('严格模式下请先认领该会话后再申请平台介入')
    }
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester'], '当前状态不能申请平台介入')
    if (!access.canEscalate) {
      throw conversationActionForbidden('只有店主、当前业务负责人或接待客服可以申请平台介入')
    }
    await escalateInTx(tx, ticket, { role: 'merchant', userId: actor.userId })
  })

  return readPostActionTicketResult(member, ticketId, 'escalated')
}
