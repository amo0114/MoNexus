import { Prisma } from '@prisma/client'
import { countSupportUnreadByTicketIds } from '../../lib/conversationReadState.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantRowShared,
  lockMerchantStaffShared,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { maskEmail } from '../../lib/email.js'
import { alreadyClaimed, conflict, forbidden, notFound } from '../../lib/httpError.js'
import { csSupportEventsTotal } from '../../lib/metrics.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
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
  assertStatus,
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
import {
  assertActiveMerchantMemberWriteInTx,
  merchantMemberIds,
  notifyMerchantSide,
  requireFreshMerchantMemberRead,
  type MerchantMember,
} from './merchantMembers.js'
import type { merchantListQuerySchema } from './schema.js'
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

/** A member never handles a conversation they opened as a buyer of the same shop. */
function memberWhere(member: MerchantMember): Prisma.SupportTicketWhereInput {
  return { merchantId: member.merchantId, channel: 'merchant', requesterUserId: { not: member.userId } }
}

function serializeItem(t: Row, now = new Date(), unreadCount?: number) {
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
  }
}

export async function listForMember(member: MerchantMember, query: z.infer<typeof merchantListQuerySchema>) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const views: Record<typeof query.view, Prisma.SupportTicketWhereInput> = {
    active: { status: { not: 'closed' } },
    waiting_human: { status: { not: 'closed' }, receptionStatus: 'waiting_human' },
    mine: { status: { not: 'closed' }, assigneeUserId: member.userId },
    unassigned: { status: { not: 'closed' }, assigneeUserId: null },
    escalated: { status: { not: 'closed' }, escalatedAt: { not: null } },
    closed: { status: 'closed' },
    all: {},
  }
  const where = { AND: [memberWhere(member), views[query.view]] }
  const [items, total] = await Promise.all([
    prisma.supportTicket.findMany({
      where,
      include: INCLUDE,
      orderBy: query.view === 'closed' || query.view === 'all'
        ? [{ lastActivityAt: 'desc' }, { id: 'desc' }]
        : [{ firstResponseDueAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.supportTicket.count({ where }),
  ])
  const now = new Date()
  const unreadMap = await countSupportUnreadByTicketIds(prisma, member.userId, 'merchant', items.map((t) => t.id))
  return { items: items.map((t) => serializeItem(t, now, unreadMap.get(t.id) ?? 0)), total, page, pageSize }
}

async function memberTicketId(member: MerchantMember, ticketNo: string, db: Tx | typeof prisma = prisma) {
  const ticket = await db.supportTicket.findFirst({ where: { ticketNo, ...memberWhere(member) }, select: { id: true } })
  if (!ticket) throw notFound('会话不存在')
  return ticket.id
}

export async function getForMember(member: MerchantMember, ticketNo: string, afterMessageId?: number) {
  const id = await memberTicketId(member, ticketNo)
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id }, include: INCLUDE })
  // Platform internal notes are excluded by the query itself.
  const [messages, unreadMap, receiptsEnabled] = await Promise.all([
    prisma.supportTicketMessage.findMany({
      where: {
        ticketId: id,
        visibility: { in: ['public', 'merchant_internal'] },
        ...(afterMessageId != null ? { id: { gt: afterMessageId } } : {}),
      },
      include: {
        attachments: { select: { id: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
        author: { select: { id: true, nickname: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    countSupportUnreadByTicketIds(prisma, member.userId, 'merchant', [id]),
    getSystemConfigValue('csReadReceiptsEnabled'),
  ])
  return {
    ...serializeItem(ticket, new Date(), unreadMap.get(id) ?? 0),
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

export async function findMemberAttachment(member: MerchantMember, ticketNo: string, attachmentId: number) {
  const attachment = await prisma.supportTicketAttachment.findFirst({
    where: { id: attachmentId, ticket: { ticketNo, ...memberWhere(member) }, message: { visibility: { in: ['public', 'merchant_internal'] } } },
    include: { storedObject: { select: { providerConfigId: true } } },
  })
  if (!attachment) throw notFound('附件不存在')
  return attachment
}

/**
 * Runs one member write transaction on the locked conversation of this shop.
 * Canonical lock order (P0-01):
 *   Slot 3 (account governance SH ASC) -> Slot 3.5 (merchant-staff SH) ->
 *   Slot 4 (Merchant SH) -> re-verify active membership/bans/capabilities ->
 *   Slot 5 (SupportTicket EX) -> Slot 8 (CustomerServiceAiTask EX).
 */
async function runMemberWriteTx<T>(
  member: MerchantMember,
  ticketId: number,
  run: (tx: Tx, ticket: Awaited<ReturnType<typeof lockTicket>>) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
    await lockMerchantStaffShared(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)
    await assertActiveMerchantMemberWriteInTx(tx, member)
    const ticket = await lockTicket(tx, ticketId)
    if (
      ticket.merchantId !== member.merchantId
      || ticket.channel !== 'merchant'
      || ticket.requesterUserId === member.userId
    ) {
      throw notFound('会话不存在')
    }
    return run(tx, ticket)
  })
}

async function memberCommand<T>(member: MerchantMember, ticketNo: string, run: (tx: Tx, ticket: Awaited<ReturnType<typeof lockTicket>>) => Promise<T>) {
  const id = await memberTicketId(member, ticketNo)
  await runMemberWriteTx(member, id, run)
  const freshMember = await requireFreshMerchantMemberRead(member)
  return getForMember(freshMember, ticketNo)
}

function assertNotEscalated(ticket: { escalatedAt: Date | null }) {
  if (ticket.escalatedAt) throw conflict('平台已介入，结案由平台处理')
}

export async function replyAsMember(
  member: MerchantMember,
  ticketNo: string,
  input: { body: string; internal: boolean; takeover?: boolean },
  images: ValidImage[],
  requestKey: string,
) {
  const ticketId = await memberTicketId(member, ticketNo)
  const takeover = input.takeover === true
  // M1 backwards-compatible payload hash preserving exact legacy field order & image digests (design.md §3.2):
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

  const prior = await prisma.supportTicketMessage.findUnique({
    where: { authorUserId_requestKey: { authorUserId: member.userId, requestKey } },
  })
  if (prior) {
    // P0-R2-01 + P1-02: fast-path replay serializes against revokeStaff/ban (Slot 3 -> 3.5 -> 4),
    // re-verifies live membership/capabilities, and returns BEFORE any claim/takeover check so
    // replaying an already-succeeded reply never throws 409 ALREADY_CLAIMED or re-takes over.
    await prisma.$transaction(async (tx) => {
      await lockAccountGovernanceSharedAsc(tx, [member.userId, member.ownerUserId])
      await lockMerchantStaffShared(tx, member.merchantId)
      await lockMerchantRowShared(tx, member.merchantId)
      await assertActiveMerchantMemberWriteInTx(tx, member)
    })
    if (prior.ticketId !== ticketId || prior.requestHash !== hash) throw idempotencyReused()
    const freshMember = await requireFreshMerchantMemberRead(member)
    return getForMember(freshMember, ticketNo)
  }

  const uploads = await uploadImages(images)
  try {
    // P0-R2-02: separate DB transaction commit from post-commit re-auth & detail read.
    await runMemberWriteTx(member, ticketId, async (tx, ticket) => {
      // 1. Succeeded request replay & digest conflict check BEFORE claim/takeover check (P1-02).
      const raced = await tx.supportTicketMessage.findUnique({
        where: { authorUserId_requestKey: { authorUserId: member.userId, requestKey } },
      })
      if (raced) {
        if (raced.ticketId !== ticketId || raced.requestHash !== hash) throw idempotencyReused()
        return
      }
      if (input.internal) assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能备注')
      else assertStatus(ticket, ['open', 'waiting_requester'], '已解决的会话不能再公开回复')

      const now = await readDbClockTimestamp(tx)

      // 2. Multi-staff claim/takeover guard applies ONLY to public replies (`!input.internal`).
      //    Internal notes (`visibility='merchant_internal'`) NEVER trigger takeover or alter claimedByUserId.
      let performingOwnerTakeover = false
      if (!input.internal) {
        const claimedByOther = ticket.receptionStatus === 'human_active'
          && ticket.claimedByUserId !== null
          && ticket.claimedByUserId !== member.userId
        if (claimedByOther) {
          if (takeover) {
            if (member.memberRole !== 'owner') {
              throw forbidden('只有店主可以强制接管他人已认领的售后会话')
            }
            performingOwnerTakeover = true
          } else {
            throw alreadyClaimed('该售后会话已由其他客服认领，如需接管回复请由店主确认后操作')
          }
        } else if (takeover && member.memberRole !== 'owner') {
          throw forbidden('只有店主可以发起强制接管')
        }
      }

      if (performingOwnerTakeover) {
        await appendEvent(tx, ticket.id, 'owner_takeover', '店主已接管该售后会话', 'merchant_internal', now)
      }

      const message = await tx.supportTicketMessage.create({
        data: {
          ticketId: ticket.id,
          authorUserId: member.userId,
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
      const nextClaimedAt = ticket.receptionStatus === 'human_active' && ticket.claimedByUserId === member.userId
        ? (ticket.claimedAt ?? now)
        : now
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: input.internal
          ? touchInternalData(now)
          : {
              ...touchVisibleData(now),
              status: 'waiting_requester',
              firstRespondedAt: ticket.firstRespondedAt ?? now,
              receptionStatus: 'human_active',
              claimedByUserId: member.userId,
              claimedAt: nextClaimedAt,
              // Human public reply clears idle timeout (design.md §3.2).
              claimExpiresAt: null,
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
    // P0-R2-02 / P0-R3-01: ONLY delete unreferenced blobs when the DB transaction definitely
    // rejected pre-commit; unknown commit outcomes preserve blobs conservatively.
    await discardUploadsOnPreCommitError(uploads, err)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw idempotencyReused()
    throw err
  }
  // Transaction committed: clean up only blobs confirmed unreferenced in DB (never throws).
  await discardUnrecorded(uploads)
  // Post-commit re-auth & detail read sits OUTSIDE the upload-cleanup catch so a
  // concurrent revocation after commit can NEVER delete committed attachment files.
  const freshMember = await requireFreshMerchantMemberRead(member)
  return getForMember(freshMember, ticketNo)
}

/** Claim human reception (explicitly decoupled from `assigneeUserId`) with M3a multi-staff takeover guard. */
export function claimAsMember(member: MerchantMember, ticketNo: string, takeover = false) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能认领接待')
    const now = await readDbClockTimestamp(tx)

    // M3a multi-staff guard (owner | staff):
    if (ticket.receptionStatus === 'human_active' && ticket.claimedByUserId === member.userId) {
      if (takeover && member.memberRole !== 'owner') {
        throw forbidden('只有店主可以发起强制接管')
      }
      return
    }
    const claimedByOther = ticket.receptionStatus === 'human_active'
      && ticket.claimedByUserId !== null
      && ticket.claimedByUserId !== member.userId
    if (claimedByOther) {
      if (takeover) {
        if (member.memberRole !== 'owner') {
          throw forbidden('只有店主可以强制接管他人已认领的售后会话')
        }
      } else {
        throw alreadyClaimed('该售后会话已由其他客服认领，如需强制接管请由店主确认后操作')
      }
    } else if (takeover && member.memberRole !== 'owner') {
      throw forbidden('只有店主可以发起强制接管')
    }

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
        claimedByUserId: member.userId,
        claimedAt: now,
        claimExpiresAt,
        clarifyConsecutive: 0,
      },
    })
    if (claimedByOther && takeover) {
      await appendEvent(tx, ticket.id, 'owner_takeover', '店主已接管该售后会话', 'merchant_internal', now)
    }
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_human_claim', now)
    await emitSupportTicketCsSyncInTx(tx, ticket, claimedByOther && takeover ? 'support_owner_takeover' : 'support_claimed')
    csSupportEventsTotal.inc({ event: 'claim', outcome: claimedByOther && takeover ? 'takeover' : 'claimed' })
  })
}

/** Release human reception back to `waiting_human` (never returns to AI); restricted to claimant or owner. */
export function releaseAsMember(member: MerchantMember, ticketNo: string) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能释放接待')
    if (ticket.receptionStatus !== 'human_active') return
    if (ticket.claimedByUserId !== member.userId && member.memberRole !== 'owner') {
      throw forbidden('仅当前认领客服或店主可释放该售后会话接待')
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
    await notifyMerchantSide(tx, ticket, 'support.buyer_handoff_merchant', event.id, {
      actorUserId: member.userId,
      everyone: true,
    })
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_released')
    csSupportEventsTotal.inc({ event: 'release', outcome: 'released' })
  })
}

export function assignAsMember(member: MerchantMember, ticketNo: string, assigneeUserId: number | null) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能分派')
    if (assigneeUserId !== null) {
      const members = await merchantMemberIds(tx, member.merchantId)
      if (!members.includes(assigneeUserId) || assigneeUserId === ticket.requesterUserId)
        throw conflict('只能分派给本店的店主或客服')
    }
    const event = await appendEvent(tx, ticket.id, 'assigned', assigneeUserId === null ? '已取消分派' : '已分派处理人', 'merchant_internal')
    // Deliberately does NOT modify receptionStatus / claimedByUserId (claim != assign) or buyer-visible activity.
    await tx.supportTicket.update({ where: { id: ticket.id }, data: { ...touchInternalData(), assigneeUserId } })
    if (assigneeUserId !== null && assigneeUserId !== member.userId)
      await notifySupport(tx, ticket, 'support.assigned_merchant', { userId: assigneeUserId, role: 'merchant' }, event.id)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_assigned')
  })
}

export function resolveAsMember(member: MerchantMember, ticketNo: string, note: string | undefined) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester'], '当前状态不能标记为已解决')
    const now = new Date()
    if (note) {
      await tx.supportTicketMessage.create({
        data: { ticketId: ticket.id, authorUserId: member.userId, authorRole: 'merchant', kind: 'message', visibility: 'public', body: note, createdAt: now },
      })
    }
    const event = await appendEvent(tx, ticket.id, 'resolved', '商家已标记为已解决，3 天内无回复将自动关闭', 'public', now)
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
        clarifyConsecutive: 0,
      },
    })
    // Immediately invalidate any in-flight AI task even when resolving without a public note (#2).
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_resolve', now)
    await notifySupport(tx, ticket, 'support.resolved_requester', { userId: ticket.requesterUserId, role: 'user' }, event.id)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_resolved')
  })
}

export function closeAsMember(member: MerchantMember, ticketNo: string, reason: string) {
  return memberCommand(member, ticketNo, async (tx, ticket) => {
    assertNotEscalated(ticket)
    assertStatus(ticket, ['open', 'waiting_requester', 'resolved'], '当前状态不能关闭')
    const now = new Date()
    await tx.supportTicketMessage.create({
      data: { ticketId: ticket.id, authorUserId: member.userId, authorRole: 'merchant', kind: 'message', visibility: 'merchant_internal', body: `关闭原因：${reason}`, createdAt: now },
    })
    await appendEvent(tx, ticket.id, 'closed_by_merchant', '商家已关闭该会话', 'public', now)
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
        clarifyConsecutive: 0,
      },
    })
    await supersedeActiveTasksInTx(tx, 'after_sales', ticket.id, 'superseded_by_close', now)
    await emitSupportTicketCsSyncInTx(tx, ticket, 'support_closed')
  })
}

export function escalateAsMember(member: MerchantMember, ticketNo: string) {
  return memberCommand(member, ticketNo, (tx, ticket) => escalateInTx(tx, ticket, { role: 'merchant', userId: member.userId }))
}
