import { Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  loadPreSalesBuyerListSummariesBatch,
  loadSupportRequesterListSummariesBatch,
  type PreSalesLastMessagePreview,
  type SupportLastMessagePreview,
} from '../../lib/conversationListSummaries.js'
import {
  countPreSalesUnreadByConversationIds,
  countSupportUnreadByTicketIds,
} from '../../lib/conversationReadState.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { badRequest } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import {
  readPeriodGroupLogicalStatesBatch,
  type LogicalPeriodGroupState,
} from '../customerServiceBilling/index.js'
import { CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT } from '../legal/documents.js'
import type { InboxChannelFilter, InboxQueryInput, InboxStatusFilter } from './schema.js'

const PG_INT4_MAX = 2_147_483_647
const BASE64URL_RE = /^[A-Za-z0-9_-]{1,512}$/
const UTC_ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export type InboxSourceType = 'pre_sales' | 'support'
export type InboxItemChannel = 'pre_sales' | 'after_sales' | 'platform'

export interface InboxCursorPayload {
  v: 1
  ts: string
  t: InboxSourceType
  id: number
}

export interface UnifiedInboxOrderSummary {
  id: number
  orderNo: string | null
  productName: string | null
}

export interface UnifiedInboxProductBrief {
  id: number
  name: string
  imageUrl: string | null
  price: number
}

export type UnifiedInboxLastMessage =
  | PreSalesLastMessagePreview
  | SupportLastMessagePreview

export interface UnifiedInboxItem {
  key: string
  sourceType: InboxSourceType
  sourceId: number
  channel: InboxItemChannel
  businessNo: string
  routePath: string
  title: string
  subtitle: string | null
  merchantId: number | null
  merchantName: string | null
  merchantAvatarUrl: string | null
  requesterRole: 'user' | 'merchant' | null
  category: string | null
  subject: string | null
  order: UnifiedInboxOrderSummary | null
  sourceProduct: UnifiedInboxProductBrief | null
  status: 'open' | 'grace' | 'waiting_requester' | 'resolved' | 'closed'
  receptionStatus: string
  escalatedAt: Date | null
  closedAt: Date | null
  graceCloseAt: Date | null
  createdAt: Date
  lastVisibleActivityAt: Date
  unreadCount: number
  lastMessage: UnifiedInboxLastMessage | null
  readByCounterparty: boolean | null
}

export interface UnifiedInboxUnreadSummary {
  preSalesUnread: number
  afterSalesUnread: number
  platformTicketUnread: number
  totalUnread: number
}

export interface UnifiedInboxResponse {
  items: UnifiedInboxItem[]
  nextCursor: string | null
  hasMore: boolean
  unreadSummary: UnifiedInboxUnreadSummary
}

const cursorPayloadSchema = z
  .object({
    v: z.literal(1),
    ts: z.string(),
    t: z.enum(['support', 'pre_sales']),
    id: z.number().int().min(1).max(PG_INT4_MAX),
  })
  .strict()

/** Encode an opaque base64url keyset tuple cursor `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)`. */
export function encodeInboxCursor(item: {
  lastVisibleActivityAt: Date
  sourceType: InboxSourceType
  sourceId: number
}): string {
  const payload: InboxCursorPayload = {
    v: 1,
    ts: item.lastVisibleActivityAt.toISOString(),
    t: item.sourceType,
    id: item.sourceId,
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

/** Decode and strictly validate an opaque base64url keyset tuple cursor (rejects malformed/out-of-range inputs with HTTP 400). */
export function decodeInboxCursor(raw: string): InboxCursorPayload {
  if (!BASE64URL_RE.test(raw)) {
    throw badRequest('游标参数无效')
  }
  const buf = Buffer.from(raw, 'base64url')
  if (buf.toString('base64url') !== raw) {
    throw badRequest('游标参数无效')
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(buf.toString('utf8'))
  } catch {
    throw badRequest('游标参数无效')
  }
  const parsed = cursorPayloadSchema.safeParse(parsedJson)
  if (!parsed.success) {
    throw badRequest('游标参数无效')
  }
  const { ts } = parsed.data
  if (!UTC_ISO_MS_RE.test(ts)) {
    throw badRequest('游标参数无效')
  }
  const date = new Date(ts)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== ts) {
    throw badRequest('游标参数无效')
  }
  const year = date.getUTCFullYear()
  if (year < 1970 || year > 9999) {
    throw badRequest('游标参数无效')
  }
  return parsed.data
}

/** Escape PostgreSQL `ILIKE` special characters (`\`, `%`, `_`) using `\` as the explicit `ESCAPE` character. */
export function escapeInboxLikePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

interface InboxCandidateRow {
  sourceType: InboxSourceType
  sourceId: number
  lastVisibleActivityAt: Date
}

function compareCandidatesDesc(a: InboxCandidateRow, b: InboxCandidateRow): number {
  const tsDiff = b.lastVisibleActivityAt.getTime() - a.lastVisibleActivityAt.getTime()
  if (tsDiff !== 0) return tsDiff
  // Exact lexicographical DESC order: 'support' > 'pre_sales'.
  if (a.sourceType !== b.sourceType) {
    return a.sourceType === 'support' ? -1 : 1
  }
  return b.sourceId - a.sourceId
}

/**
 * Parameterized `Prisma.Sql` candidate query for owned `SupportTicket` rows.
 * Exported verbatim so `EXPLAIN (ANALYZE, FORMAT JSON)` tests validate the exact production SQL.
 *
 * - Uses bare `t."lastVisibleActivityAt"` comparisons against `(${ts}::timestamptz AT TIME ZONE 'UTC')`
 *   so PostgreSQL preserves B-tree Index Scan order on
 *   `SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx` /
 *   `SupportTicket_requester_channel_visible_id_idx` with zero `Sort` node AND stays immune to
 *   non-UTC PostgreSQL session `TimeZone`.
 * - Business-field `q` never scans `SupportTicketMessage.body` and never matches `Merchant.name` on
 *   `channel = 'platform'` merchant-requester tickets.
 */
export function buildInboxSupportCandidatesQuery(params: {
  userId: number
  channel: Extract<InboxChannelFilter, 'all' | 'after_sales' | 'platform'>
  status: InboxStatusFilter
  unreadOnly: boolean
  likePattern: string | null
  cursor: InboxCursorPayload | null
  take: number
}): Prisma.Sql {
  const joins: Prisma.Sql[] = []
  const conditions: Prisma.Sql[] = [Prisma.sql`t."requesterUserId" = ${params.userId}`]

  if (params.channel === 'after_sales') {
    conditions.push(Prisma.sql`t."channel" = 'merchant'`)
  } else if (params.channel === 'platform') {
    conditions.push(Prisma.sql`t."channel" = 'platform'`)
  }

  if (params.status === 'active') {
    conditions.push(Prisma.sql`t."status" <> 'closed'`)
  } else if (params.status === 'closed') {
    conditions.push(Prisma.sql`t."status" = 'closed'`)
  }

  if (params.cursor) {
    if (params.cursor.t === 'support') {
      conditions.push(
        Prisma.sql`(t."lastVisibleActivityAt", t."id") < ((${params.cursor.ts}::timestamptz AT TIME ZONE 'UTC'), ${params.cursor.id}::int)`,
      )
    } else {
      // Because 'support' > 'pre_sales' in DESC order, every support row sharing `cursor.ts`
      // appeared before `(cursor.ts, 'pre_sales', cursor.id)` on an earlier page.
      conditions.push(
        Prisma.sql`t."lastVisibleActivityAt" < (${params.cursor.ts}::timestamptz AT TIME ZONE 'UTC')`,
      )
    }
  }

  if (params.unreadOnly) {
    joins.push(Prisma.sql`
      LEFT JOIN "ConversationReadState" ur
        ON ur."principalUserId" = ${params.userId}
        AND ur."participantRole" = 'buyer'
        AND ur."conversationType" = 'support'
        AND ur."conversationId" = t."id"
    `)
    // Exact AG-01 requester unread predicate (mirrors conversationReadState.ts).
    conditions.push(Prisma.sql`
      EXISTS (
        SELECT 1
        FROM "SupportTicketMessage" um
        WHERE um."ticketId" = t."id"
          AND um."visibility" = 'public'
          AND um."kind" = 'message'
          AND um."authorRole" <> 'system'
          AND um."authorUserId" IS DISTINCT FROM ${params.userId}
          AND um."id" > COALESCE(ur."lastReadMessageId", 0)
      )
    `)
  }

  if (params.likePattern !== null) {
    joins.push(Prisma.sql`
      LEFT JOIN "Merchant" m ON m."id" = t."merchantId"
      LEFT JOIN "Order" o ON o."id" = t."orderId"
      LEFT JOIN "Product" op ON op."id" = o."productId"
    `)
    conditions.push(Prisma.sql`
      (
        t."ticketNo" ILIKE ${params.likePattern} ESCAPE '\\'
        OR t."subject" ILIKE ${params.likePattern} ESCAPE '\\'
        OR (t."channel" = 'merchant' AND m."name" ILIKE ${params.likePattern} ESCAPE '\\')
        OR o."orderNo" ILIKE ${params.likePattern} ESCAPE '\\'
        OR COALESCE(o."productNameSnapshot", op."name") ILIKE ${params.likePattern} ESCAPE '\\'
      )
    `)
  }

  const joinClause = joins.length > 0 ? Prisma.join(joins, ' ') : Prisma.empty
  const whereClause = Prisma.join(conditions, ' AND ')

  return Prisma.sql`
    SELECT
      t."id" AS "id",
      (t."lastVisibleActivityAt" AT TIME ZONE 'UTC') AS "lastVisibleActivityAt"
    FROM "SupportTicket" t
    ${joinClause}
    WHERE ${whereClause}
    ORDER BY t."lastVisibleActivityAt" DESC, t."id" DESC
    LIMIT ${params.take}
  `
}

/**
 * Parameterized `Prisma.Sql` candidate query for owned `PreSalesConversation` rows.
 * Exported verbatim so `EXPLAIN (ANALYZE, FORMAT JSON)` tests validate the exact production SQL.
 *
 * - Preserves B-tree Index Scan order on
 *   `PreSalesConversation_buyerUserId_lastActivityAt_id_idx` /
 *   `PreSalesConversation_buyer_status_activity_id_idx` with zero `Sort` node.
 * - Accounts for logically-closed period groups whose grace window expired prior to lifecycle cron,
 *   guaranteeing 100% consistency between `status=active|closed` filtering and serialized `status`.
 * - Business-field `q` matches `conversationNo`, `Merchant.name`, `sourceProduct.name`, and
 *   `initialProduct.name` without scanning `PreSalesMessage.body`.
 */
export function buildInboxPreSalesCandidatesQuery(params: {
  userId: number
  status: InboxStatusFilter
  logicallyClosedGroupIds: readonly number[]
  unreadOnly: boolean
  likePattern: string | null
  cursor: InboxCursorPayload | null
  take: number
}): Prisma.Sql {
  const joins: Prisma.Sql[] = []
  const conditions: Prisma.Sql[] = [Prisma.sql`c."buyerUserId" = ${params.userId}`]

  if (params.status === 'active') {
    conditions.push(Prisma.sql`c."status" IN ('open', 'grace')`)
    if (params.logicallyClosedGroupIds.length > 0) {
      conditions.push(
        Prisma.sql`NOT (c."servicePeriodGroupId" = ANY(${[...params.logicallyClosedGroupIds]}::int[]))`,
      )
    }
  } else if (params.status === 'closed') {
    if (params.logicallyClosedGroupIds.length > 0) {
      conditions.push(
        Prisma.sql`(c."status" = 'closed' OR (c."status" IN ('open', 'grace') AND c."servicePeriodGroupId" = ANY(${[...params.logicallyClosedGroupIds]}::int[])))`,
      )
    } else {
      conditions.push(Prisma.sql`c."status" = 'closed'`)
    }
  }

  if (params.cursor) {
    if (params.cursor.t === 'pre_sales') {
      conditions.push(
        Prisma.sql`(c."lastActivityAt", c."id") < (${params.cursor.ts}::timestamptz, ${params.cursor.id}::int)`,
      )
    } else {
      // Because 'support' > 'pre_sales' in DESC order, pre_sales rows sharing `cursor.ts`
      // sort AFTER `(cursor.ts, 'support', cursor.id)` and MUST be included (`<=`).
      conditions.push(Prisma.sql`c."lastActivityAt" <= ${params.cursor.ts}::timestamptz`)
    }
  }

  if (params.unreadOnly) {
    joins.push(Prisma.sql`
      LEFT JOIN "ConversationReadState" ur
        ON ur."principalUserId" = ${params.userId}
        AND ur."participantRole" = 'buyer'
        AND ur."conversationType" = 'pre_sales'
        AND ur."conversationId" = c."id"
    `)
    // Exact AG-01 buyer pre-sales unread predicate (mirrors conversationReadState.ts).
    conditions.push(Prisma.sql`
      EXISTS (
        SELECT 1
        FROM "PreSalesMessage" um
        WHERE um."conversationId" = c."id"
          AND um."kind" = 'message'
          AND um."authorRole" = 'merchant'
          AND um."id" > COALESCE(ur."lastReadMessageId", 0)
      )
    `)
  }

  if (params.likePattern !== null) {
    joins.push(Prisma.sql`
      LEFT JOIN "Merchant" m ON m."id" = c."merchantId"
      LEFT JOIN "Product" sp ON sp."id" = c."sourceProductId"
      LEFT JOIN "Product" ip ON ip."id" = c."initialProductId"
    `)
    conditions.push(Prisma.sql`
      (
        c."conversationNo" ILIKE ${params.likePattern} ESCAPE '\\'
        OR m."name" ILIKE ${params.likePattern} ESCAPE '\\'
        OR sp."name" ILIKE ${params.likePattern} ESCAPE '\\'
        OR ip."name" ILIKE ${params.likePattern} ESCAPE '\\'
      )
    `)
  }

  const joinClause = joins.length > 0 ? Prisma.join(joins, ' ') : Prisma.empty
  const whereClause = Prisma.join(conditions, ' AND ')

  return Prisma.sql`
    SELECT
      c."id" AS "id",
      c."lastActivityAt" AS "lastVisibleActivityAt"
    FROM "PreSalesConversation" c
    ${joinClause}
    WHERE ${whereClause}
    ORDER BY c."lastActivityAt" DESC, c."id" DESC
    LIMIT ${params.take}
  `
}

/** Snapshot-consistent global pre-sales unread count for the buyer (mirrors `getRequesterUnreadSummary`). */
export function buildInboxUnreadSummaryPreSalesQuery(userId: number): Prisma.Sql {
  return Prisma.sql`
    SELECT COALESCE(COUNT(*), 0)::bigint AS "unreadCount"
    FROM "PreSalesConversation" c
    INNER JOIN "PreSalesMessage" m
      ON m."conversationId" = c."id"
    LEFT JOIN "ConversationReadState" r
      ON r."principalUserId" = ${userId}
      AND r."participantRole" = 'buyer'
      AND r."conversationType" = 'pre_sales'
      AND r."conversationId" = c."id"
    WHERE c."buyerUserId" = ${userId}
      AND m."kind" = 'message'
      AND m."authorRole" = 'merchant'
      AND m."id" > COALESCE(r."lastReadMessageId", 0)
  `
}

/** Snapshot-consistent global support unread counts grouped by `channel` (mirrors `getRequesterUnreadSummary`). */
export function buildInboxUnreadSummarySupportQuery(userId: number): Prisma.Sql {
  return Prisma.sql`
    SELECT
      t."channel" AS "channel",
      COUNT(*)::bigint AS "unreadCount"
    FROM "SupportTicket" t
    INNER JOIN "SupportTicketMessage" m
      ON m."ticketId" = t."id"
    LEFT JOIN "ConversationReadState" r
      ON r."principalUserId" = ${userId}
      AND r."participantRole" = 'buyer'
      AND r."conversationType" = 'support'
      AND r."conversationId" = t."id"
    WHERE t."requesterUserId" = ${userId}
      AND m."kind" = 'message'
      AND m."visibility" = 'public'
      AND m."authorRole" <> 'system'
      AND m."authorUserId" IS DISTINCT FROM ${userId}
      AND m."id" > COALESCE(r."lastReadMessageId", 0)
    GROUP BY t."channel"
  `
}

function resolveEffectivePreSalesStatus(
  conv: { status: string; graceCloseAt: Date | null },
  logicalState?: LogicalPeriodGroupState | null,
): { effectiveStatus: 'open' | 'grace' | 'closed'; effectiveGraceCloseAt: Date | null } {
  if (conv.status === 'closed') {
    return { effectiveStatus: 'closed', effectiveGraceCloseAt: conv.graceCloseAt }
  }
  if (!logicalState) {
    return {
      effectiveStatus: conv.status === 'grace' ? 'grace' : 'open',
      effectiveGraceCloseAt: conv.graceCloseAt,
    }
  }
  if (logicalState.logicalStatus === 'closed') {
    return {
      effectiveStatus: 'closed',
      effectiveGraceCloseAt: logicalState.effectiveGraceCloseAt ?? conv.graceCloseAt,
    }
  }
  if (logicalState.logicalStatus === 'grace' || conv.status === 'grace') {
    return {
      effectiveStatus: 'grace',
      effectiveGraceCloseAt: logicalState.effectiveGraceCloseAt ?? conv.graceCloseAt,
    }
  }
  return { effectiveStatus: 'open', effectiveGraceCloseAt: null }
}

/**
 * `GET /api/support/inbox`: unified multi-channel buyer/requester inbox merging owned
 * `PreSalesConversation` and `SupportTicket` rows via cross-table top-(K+1) slice merge
 * inside a single `REPEATABLE READ` transaction snapshot.
 */
export async function listUnifiedInbox(
  userId: number,
  query: InboxQueryInput,
): Promise<UnifiedInboxResponse> {
  const cursor = query.cursor !== undefined ? decodeInboxCursor(query.cursor) : null
  const trimmedQ = query.q && query.q.length > 0 ? query.q : null
  const likePattern = trimmedQ !== null ? escapeInboxLikePattern(trimmedQ) : null
  const limit = query.limit
  const take = limit + 1

  const includePreSales = query.channel === 'all' || query.channel === 'pre_sales'
  const includeSupport = query.channel !== 'pre_sales'
  const supportChannel: Extract<InboxChannelFilter, 'all' | 'after_sales' | 'platform'> =
    query.channel === 'after_sales'
      ? 'after_sales'
      : query.channel === 'platform'
        ? 'platform'
        : 'all'

  return prisma.$transaction(
    async (tx) => {
      // 1) Read snapshot-consistent DB clock, read-receipts kill-switch, and global unread summary.
      //    When filtering pre-sales by `active`/`closed`, also evaluate real-time logical status
      //    of the buyer's open/grace period groups so SQL filtering matches serialized `status`.
      const [dbNow, receiptsEnabledRaw, preSalesUnreadRows, supportUnreadRows, openGroupRows] = await Promise.all([
        readDbClockTimestamp(tx),
        getSystemConfigValue('csReadReceiptsEnabled', tx),
        tx.$queryRaw<Array<{ unreadCount: bigint }>>(buildInboxUnreadSummaryPreSalesQuery(userId)),
        tx.$queryRaw<Array<{ channel: string; unreadCount: bigint }>>(buildInboxUnreadSummarySupportQuery(userId)),
        includePreSales && query.status !== 'all'
          ? tx.$queryRaw<Array<{ servicePeriodGroupId: number }>>`
              SELECT DISTINCT "servicePeriodGroupId"
              FROM "PreSalesConversation"
              WHERE "buyerUserId" = ${userId}
                AND "status" IN ('open', 'grace')
            `
          : Promise.resolve<Array<{ servicePeriodGroupId: number }>>([]),
      ])

      const receiptsEnabled = receiptsEnabledRaw === 1

      const preSalesUnread = Number(preSalesUnreadRows[0]?.unreadCount ?? 0n)
      let afterSalesUnread = 0
      let platformTicketUnread = 0
      for (const row of supportUnreadRows) {
        const count = Number(row.unreadCount)
        if (row.channel === 'merchant') afterSalesUnread += count
        else platformTicketUnread += count
      }
      const unreadSummary: UnifiedInboxUnreadSummary = {
        preSalesUnread,
        afterSalesUnread,
        platformTicketUnread,
        totalUnread: preSalesUnread + afterSalesUnread + platformTicketUnread,
      }

      const logicalStates = new Map<number, LogicalPeriodGroupState>()
      const logicallyClosedGroupIds: number[] = []
      if (openGroupRows.length > 0) {
        const evaluated = await readPeriodGroupLogicalStatesBatch(
          tx,
          openGroupRows.map((r) => Number(r.servicePeriodGroupId)),
          dbNow,
        )
        for (const [groupId, state] of evaluated) {
          logicalStates.set(groupId, state)
          if (state.logicalStatus === 'closed') {
            logicallyClosedGroupIds.push(groupId)
          }
        }
      }

      // 2) Top-(limit + 1) candidate fetch from each enabled source table.
      const [supportCandidatesRaw, preSalesCandidatesRaw] = await Promise.all([
        includeSupport
          ? tx.$queryRaw<Array<{ id: number; lastVisibleActivityAt: Date }>>(
              buildInboxSupportCandidatesQuery({
                userId,
                channel: supportChannel,
                status: query.status,
                unreadOnly: query.unreadOnly,
                likePattern,
                cursor,
                take,
              }),
            )
          : Promise.resolve<Array<{ id: number; lastVisibleActivityAt: Date }>>([]),
        includePreSales
          ? tx.$queryRaw<Array<{ id: number; lastVisibleActivityAt: Date }>>(
              buildInboxPreSalesCandidatesQuery({
                userId,
                status: query.status,
                logicallyClosedGroupIds,
                unreadOnly: query.unreadOnly,
                likePattern,
                cursor,
                take,
              }),
            )
          : Promise.resolve<Array<{ id: number; lastVisibleActivityAt: Date }>>([]),
      ])

      // 3) Deterministic merge-sort on `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)`.
      const merged: InboxCandidateRow[] = [
        ...supportCandidatesRaw.map((r) => ({
          sourceType: 'support' as const,
          sourceId: Number(r.id),
          lastVisibleActivityAt:
            r.lastVisibleActivityAt instanceof Date
              ? r.lastVisibleActivityAt
              : new Date(r.lastVisibleActivityAt),
        })),
        ...preSalesCandidatesRaw.map((r) => ({
          sourceType: 'pre_sales' as const,
          sourceId: Number(r.id),
          lastVisibleActivityAt:
            r.lastVisibleActivityAt instanceof Date
              ? r.lastVisibleActivityAt
              : new Date(r.lastVisibleActivityAt),
        })),
      ].sort(compareCandidatesDesc)

      const hasMore = merged.length > limit
      const pageCandidates = merged.slice(0, limit)

      if (pageCandidates.length === 0) {
        return {
          items: [],
          nextCursor: null,
          hasMore: false,
          unreadSummary,
        }
      }

      const supportIds = pageCandidates
        .filter((c) => c.sourceType === 'support')
        .map((c) => c.sourceId)
      const preSalesIds = pageCandidates
        .filter((c) => c.sourceType === 'pre_sales')
        .map((c) => c.sourceId)

      // 4) Batch hydrate details, unread counts, public previews, and verified counterparty read state (O(1) queries).
      const [
        supportRows,
        supportUnreadMap,
        preSalesRows,
        preSalesUnreadMap,
      ] = await Promise.all([
        supportIds.length > 0
          ? tx.supportTicket.findMany({
              where: { id: { in: supportIds }, requesterUserId: userId },
              select: {
                id: true,
                ticketNo: true,
                channel: true,
                requesterUserId: true,
                requesterRole: true,
                merchantId: true,
                category: true,
                subject: true,
                status: true,
                receptionStatus: true,
                escalatedAt: true,
                closedAt: true,
                createdAt: true,
                merchant: { select: { name: true } },
                order: {
                  select: {
                    id: true,
                    orderNo: true,
                    productNameSnapshot: true,
                    product: { select: { name: true } },
                  },
                },
              },
            })
          : Promise.resolve([]),
        supportIds.length > 0
          ? countSupportUnreadByTicketIds(tx, userId, 'buyer', supportIds)
          : Promise.resolve(new Map<number, number>()),
        preSalesIds.length > 0
          ? tx.preSalesConversation.findMany({
              where: { id: { in: preSalesIds }, buyerUserId: userId },
              select: {
                id: true,
                conversationNo: true,
                buyerUserId: true,
                merchantId: true,
                servicePeriodGroupId: true,
                status: true,
                receptionStatus: true,
                closedAt: true,
                graceCloseAt: true,
                createdAt: true,
                merchant: { select: { name: true } },
                sourceProduct: {
                  select: { id: true, name: true, imageUrl: true, price: true },
                },
              },
            })
          : Promise.resolve([]),
        preSalesIds.length > 0
          ? countPreSalesUnreadByConversationIds(tx, userId, 'buyer', preSalesIds)
          : Promise.resolve(new Map<number, number>()),
      ])

      const missingPreSalesGroupIds = preSalesRows
        .filter((c) => c.status !== 'closed' && !logicalStates.has(c.servicePeriodGroupId))
        .map((c) => c.servicePeriodGroupId)

      const [supportSummaryMap, preSalesSummaryMap, extraLogicalStates] = await Promise.all([
        supportRows.length > 0
          ? loadSupportRequesterListSummariesBatch(tx, {
              tickets: supportRows,
              receiptsEnabled,
              receiptEffectiveAt: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
            })
          : Promise.resolve(new Map()),
        preSalesRows.length > 0
          ? loadPreSalesBuyerListSummariesBatch(tx, {
              conversations: preSalesRows,
              receiptsEnabled,
              receiptEffectiveAt: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
            })
          : Promise.resolve(new Map()),
        missingPreSalesGroupIds.length > 0
          ? readPeriodGroupLogicalStatesBatch(tx, missingPreSalesGroupIds, dbNow)
          : Promise.resolve(new Map<number, LogicalPeriodGroupState>()),
      ])

      for (const [groupId, state] of extraLogicalStates) {
        logicalStates.set(groupId, state)
      }

      const supportById = new Map(supportRows.map((t) => [t.id, t]))
      const preSalesById = new Map(preSalesRows.map((c) => [c.id, c]))

      const items: UnifiedInboxItem[] = []
      for (const candidate of pageCandidates) {
        if (candidate.sourceType === 'support') {
          const t = supportById.get(candidate.sourceId)
          if (!t) continue
          const isMerchantChannel = t.channel === 'merchant'
          const merchantName = isMerchantChannel ? t.merchant?.name ?? null : null
          const summary = supportSummaryMap.get(t.id)
          const requesterRole: 'user' | 'merchant' = t.requesterRole === 'merchant' ? 'merchant' : 'user'
          items.push({
            key: `support:${t.id}`,
            sourceType: 'support',
            sourceId: t.id,
            channel: isMerchantChannel ? 'after_sales' : 'platform',
            businessNo: t.ticketNo,
            routePath: `/support/${encodeURIComponent(t.ticketNo)}`,
            title: isMerchantChannel ? (merchantName || t.subject) : t.subject,
            subtitle: isMerchantChannel
              ? (merchantName ? t.subject : null)
              : (requesterRole === 'merchant' ? '平台工单 · 商家身份' : '平台客服'),
            merchantId: isMerchantChannel ? t.merchantId : null,
            merchantName,
            merchantAvatarUrl: null,
            requesterRole,
            category: t.category,
            subject: t.subject,
            order: t.order
              ? {
                  id: t.order.id,
                  orderNo: t.order.orderNo,
                  productName: t.order.productNameSnapshot ?? t.order.product?.name ?? null,
                }
              : null,
            sourceProduct: null,
            status: t.status as UnifiedInboxItem['status'],
            receptionStatus: t.receptionStatus,
            escalatedAt: t.escalatedAt,
            closedAt: t.closedAt,
            graceCloseAt: null,
            createdAt: t.createdAt,
            lastVisibleActivityAt: candidate.lastVisibleActivityAt,
            unreadCount: supportUnreadMap.get(t.id) ?? 0,
            lastMessage: summary?.lastMessage ?? null,
            readByCounterparty: isMerchantChannel ? (summary?.readByCounterparty ?? null) : null,
          })
        } else {
          const c = preSalesById.get(candidate.sourceId)
          if (!c) continue
          const { effectiveStatus, effectiveGraceCloseAt } = resolveEffectivePreSalesStatus(
            c,
            logicalStates.get(c.servicePeriodGroupId),
          )
          const summary = preSalesSummaryMap.get(c.id)
          items.push({
            key: `pre_sales:${c.id}`,
            sourceType: 'pre_sales',
            sourceId: c.id,
            channel: 'pre_sales',
            businessNo: c.conversationNo,
            routePath: `/pre-sales/${encodeURIComponent(c.conversationNo)}`,
            title: c.merchant.name,
            subtitle: c.sourceProduct?.name ?? null,
            merchantId: c.merchantId,
            merchantName: c.merchant.name,
            merchantAvatarUrl: null,
            requesterRole: null,
            category: null,
            subject: null,
            order: null,
            sourceProduct: c.sourceProduct
              ? {
                  id: c.sourceProduct.id,
                  name: c.sourceProduct.name,
                  imageUrl: c.sourceProduct.imageUrl,
                  price: c.sourceProduct.price,
                }
              : null,
            status: effectiveStatus,
            receptionStatus: c.receptionStatus,
            escalatedAt: null,
            closedAt: c.closedAt,
            graceCloseAt: effectiveGraceCloseAt,
            createdAt: c.createdAt,
            lastVisibleActivityAt: candidate.lastVisibleActivityAt,
            unreadCount: preSalesUnreadMap.get(c.id) ?? 0,
            lastMessage: summary?.lastMessage ?? null,
            readByCounterparty: summary?.readByCounterparty ?? null,
          })
        }
      }

      const lastItem = items[items.length - 1]
      const nextCursor = hasMore && lastItem ? encodeInboxCursor(lastItem) : null

      return {
        items,
        nextCursor,
        hasMore: Boolean(hasMore && nextCursor),
        unreadSummary,
      }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )
}
