import { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'

const MAX_PREVIEW_CODE_POINTS = 120

export type PreSalesLastMessagePreview = {
  id: number
  kind: 'message' | 'event' | 'product_card'
  author: 'buyer' | 'merchant' | 'system'
  senderType: 'human' | 'ai' | 'system'
  preview: string
  hasAttachments: false
  createdAt: Date
}

export type SupportLastMessagePreview = {
  id: number
  kind: 'message' | 'event'
  author: 'requester' | 'merchant' | 'platform' | 'system'
  senderType: 'human' | 'ai' | 'system'
  preview: string
  hasAttachments: boolean
  createdAt: Date
}

export type MerchantSupportLastMessagePreview = {
  id: number
  kind: 'message' | 'event'
  visibility: 'public' | 'merchant_internal'
  author: 'buyer' | 'merchant' | 'platform' | 'system'
  senderType: 'human' | 'ai' | 'system'
  preview: string
  hasAttachments: boolean
  createdAt: Date
}

export type MerchantPreSalesLastMessagePreview = PreSalesLastMessagePreview

export type MerchantSupportLiveAuthSnapshot = {
  status: string
  receptionStatus: string
  claimedByUserId: number | null
  claimedByNickname: string | null
  claimedAt: Date | null
  claimExpiresAt: Date | null
  assigneeUserId: number | null
  assigneeStaffId: number | null
  assigneeNickname: string | null
  assignmentEpoch: number
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
  escalatedAt: Date | null
  firstRespondedAt: Date | null
  lastActivityAt: Date
  resolvedAt: Date | null
  closedAt: Date | null
}

export type MerchantPreSalesLiveAuthSnapshot = {
  status: string
  closeReason: string | null
  sourceProductId: number | null
  sourceProduct: {
    id: number
    name: string
    imageUrl: string | null
    price: number
    status: string
    archivedAt: Date | null
  } | null
  receptionStatus: string
  claimedByUserId: number | null
  claimedByNickname: string | null
  claimedAt: Date | null
  claimExpiresAt: Date | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
  closedAt: Date | null
  graceCloseAt: Date | null
  lastActivityAt: Date
}

export type SupportMerchantListView =
  | 'active'
  | 'waiting_human'
  | 'claimed_by_me'
  | 'mine'
  | 'unassigned'
  | 'escalated'
  | 'closed'
  | 'all'

export type PreSalesMerchantListView =
  | 'active'
  | 'waiting_human'
  | 'mine'
  | 'closed'
  | 'all'

export type MerchantAtomicListPageRow<TMessage, TLiveAuth> = {
  id: number
  authorized: boolean
  lastMessage: TMessage | null
  liveAuth: TLiveAuth
}

export type MerchantAtomicListPage<TMessage, TLiveAuth> = {
  total: number
  rows: Array<MerchantAtomicListPageRow<TMessage, TLiveAuth>>
}

export type MerchantAuthorizedListSummary<TMessage, TLiveAuth = undefined> = {
  authorized: boolean
  lastMessage: TMessage | null
  liveAuth?: TLiveAuth
}

export type ConversationListSummary<TMessage> = {
  lastMessage: TMessage | null
  readByCounterparty: boolean | null
}

type ReadDb = Pick<Prisma.TransactionClient, '$queryRaw'> | typeof prisma

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** Collapse whitespace/newlines into a single line and clamp cleanly by Unicode code points. */
export function normalizePreviewText(raw: string, maxCodePoints = MAX_PREVIEW_CODE_POINTS): string {
  const collapsed = collapseWhitespace(raw)
  if (collapsed.length === 0) return ''
  const chars = Array.from(collapsed)
  if (chars.length <= maxCodePoints) return collapsed
  return `${chars.slice(0, maxCodePoints).join('')}…`
}

function formatPreSalesPreview(kind: string, body: string, contextProductName: string | null): string {
  if (kind === 'product_card') {
    const label = collapseWhitespace(body || contextProductName || '')
    return label ? normalizePreviewText(`[商品] ${label}`) : '[商品]'
  }
  return normalizePreviewText(body)
}

function formatSupportPreview(kind: string, body: string, hasAttachments: boolean): string {
  if (kind === 'event') {
    return normalizePreviewText(body)
  }
  const text = collapseWhitespace(body)
  if (hasAttachments) {
    return text ? normalizePreviewText(`[图片] ${text}`) : '[图片]'
  }
  return normalizePreviewText(text)
}

type RawPreSalesLatestRow = {
  conversationId: number
  id: number
  kind: string
  authorRole: string
  authorUserId: number | null
  senderType: string
  body: string
  createdAt: Date
  contextProductName: string | null
}

/**
 * Parameterized `Prisma.Sql` builders shared verbatim between production batch queries
 * and `EXPLAIN (ANALYZE, FORMAT JSON)` regression tests (eliminates SQL drift / false positives).
 */
export function buildPreSalesLatestMessagesQuery(ids: number[]): Prisma.Sql {
  return Prisma.sql`
    SELECT
      m."conversationId",
      m."id",
      m."kind",
      m."authorRole",
      m."authorUserId",
      m."senderType",
      m."body",
      m."createdAt",
      p."name" AS "contextProductName"
    FROM unnest(${ids}::int[]) AS req("conversationId")
    CROSS JOIN LATERAL (
      SELECT
        pm."conversationId",
        pm."id",
        pm."kind",
        pm."authorRole",
        pm."authorUserId",
        pm."senderType",
        pm."body",
        pm."createdAt",
        pm."contextProductIdSnapshot"
      FROM "PreSalesMessage" pm
      WHERE pm."conversationId" = req."conversationId"
      ORDER BY pm."id" DESC
      LIMIT 1
    ) m
    LEFT JOIN "Product" p ON p."id" = m."contextProductIdSnapshot"
  `
}

export function buildPreSalesVerifiedReceiptsQuery(eligibleIds: number[], receiptEffectiveAt: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT r."conversationId", r."lastViewedPublicMessageId"
    FROM "ConversationReceiptState" r
    INNER JOIN "PreSalesConversation" c
      ON c."id" = r."conversationId"
    INNER JOIN "PreSalesMessage" m
      ON m."id" = r."lastViewedPublicMessageId"
      AND m."conversationId" = c."id"
    WHERE r."conversationType" = 'pre_sales'
      AND r."readerSide" = 'merchant'
      AND r."conversationId" = ANY(${eligibleIds}::int[])
      AND r."lastViewedPublicMessageId" > 0
      AND m."kind" = 'message'
      AND m."authorRole" = 'buyer'
      AND m."senderType" = 'human'
      AND m."authorUserId" = c."buyerUserId"
      AND m."createdAt" >= ${receiptEffectiveAt}::timestamptz
  `
}

export function buildSupportLatestPublicMessagesQuery(ids: number[]): Prisma.Sql {
  // `SupportTicketMessage.createdAt` is TIMESTAMP(3) storing UTC wall clock; tag explicitly via
  // `AT TIME ZONE 'UTC'` so both returned dates and cutoff comparisons are immune to PG session TimeZone.
  return Prisma.sql`
    SELECT
      m."ticketId",
      m."id",
      m."kind",
      m."authorRole",
      m."authorUserId",
      m."senderType",
      m."body",
      (m."createdAt" AT TIME ZONE 'UTC') AS "createdAt",
      EXISTS (
        SELECT 1 FROM "SupportTicketAttachment" a WHERE a."messageId" = m."id"
      ) AS "hasAttachments"
    FROM unnest(${ids}::int[]) AS req("ticketId")
    CROSS JOIN LATERAL (
      SELECT
        sm."ticketId",
        sm."id",
        sm."kind",
        sm."authorRole",
        sm."authorUserId",
        sm."senderType",
        sm."body",
        sm."createdAt"
      FROM "SupportTicketMessage" sm
      WHERE sm."ticketId" = req."ticketId"
        AND sm."visibility" = 'public'
      ORDER BY sm."id" DESC
      LIMIT 1
    ) m
  `
}

export function buildSupportVerifiedReceiptsQuery(eligibleIds: number[], receiptEffectiveAt: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT r."conversationId", r."lastViewedPublicMessageId"
    FROM "ConversationReceiptState" r
    INNER JOIN "SupportTicket" t
      ON t."id" = r."conversationId"
      AND t."channel" = 'merchant'
    INNER JOIN "SupportTicketMessage" m
      ON m."id" = r."lastViewedPublicMessageId"
      AND m."ticketId" = t."id"
    WHERE r."conversationType" = 'support'
      AND r."readerSide" = 'merchant'
      AND r."conversationId" = ANY(${eligibleIds}::int[])
      AND r."lastViewedPublicMessageId" > 0
      AND m."kind" = 'message'
      AND m."visibility" = 'public'
      AND m."authorRole" = 'user'
      AND m."senderType" = 'human'
      AND m."authorUserId" = t."requesterUserId"
      AND (m."createdAt" AT TIME ZONE 'UTC') >= ${receiptEffectiveAt}::timestamptz
  `
}

/**
 * Batch-load latest public message preview and derived `readByCounterparty` for a page
 * of buyer pre-sales conversations using at most 2 index-backed queries (zero N+1):
 * 1) `CROSS JOIN LATERAL (... ORDER BY id DESC LIMIT 1)` over `PreSalesMessage_conversationId_id_idx`
 * 2) Verified `ConversationReceiptState` batch join (skipped when kill-switch is off or no row has an eligible latest buyer message)
 */
export async function loadPreSalesBuyerListSummariesBatch(
  db: ReadDb,
  input: {
    conversations: ReadonlyArray<{ id: number; buyerUserId: number }>
    receiptsEnabled: boolean
    receiptEffectiveAt: Date
  },
): Promise<Map<number, ConversationListSummary<PreSalesLastMessagePreview>>> {
  const result = new Map<number, ConversationListSummary<PreSalesLastMessagePreview>>()
  const convById = new Map<number, { id: number; buyerUserId: number }>()
  for (const conv of input.conversations) {
    if (Number.isSafeInteger(conv.id) && conv.id > 0 && !convById.has(conv.id)) {
      convById.set(conv.id, conv)
      result.set(conv.id, { lastMessage: null, readByCounterparty: null })
    }
  }
  const ids = [...convById.keys()]
  if (ids.length === 0) return result

  const latestRows = await db.$queryRaw<RawPreSalesLatestRow[]>(buildPreSalesLatestMessagesQuery(ids))

  const cutoffMs = input.receiptEffectiveAt.getTime()
  const eligibleLatestByConvId = new Map<number, number>()

  for (const row of latestRows) {
    const convId = Number(row.conversationId)
    const conv = convById.get(convId)
    if (!conv) continue

    const messageId = Number(row.id)
    const author: PreSalesLastMessagePreview['author'] =
      row.authorRole === 'buyer'
        ? 'buyer'
        : row.authorRole === 'merchant'
          ? 'merchant'
          : 'system'
    const kind: PreSalesLastMessagePreview['kind'] =
      row.kind === 'product_card'
        ? 'product_card'
        : row.kind === 'event'
          ? 'event'
          : 'message'
    const senderType: PreSalesLastMessagePreview['senderType'] =
      row.senderType === 'ai'
        ? 'ai'
        : row.senderType === 'system'
          ? 'system'
          : 'human'
    const createdAt = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt)

    result.set(convId, {
      lastMessage: {
        id: messageId,
        kind,
        author,
        senderType,
        preview: formatPreSalesPreview(kind, row.body, row.contextProductName),
        hasAttachments: false,
        createdAt,
      },
      readByCounterparty: null,
    })

    if (
      input.receiptsEnabled
      && kind === 'message'
      && row.authorRole === 'buyer'
      && senderType === 'human'
      && row.authorUserId === conv.buyerUserId
      && createdAt.getTime() >= cutoffMs
    ) {
      eligibleLatestByConvId.set(convId, messageId)
    }
  }

  const eligibleIds = [...eligibleLatestByConvId.keys()]
  if (input.receiptsEnabled && eligibleIds.length > 0) {
    // Defense-in-depth batch join: stored watermark must point to an eligible post-cutoff buyer human message.
    const verifiedReceipts = await db.$queryRaw<Array<{ conversationId: number; lastViewedPublicMessageId: number }>>(
      buildPreSalesVerifiedReceiptsQuery(eligibleIds, input.receiptEffectiveAt),
    )
    for (const receipt of verifiedReceipts) {
      const convId = Number(receipt.conversationId)
      const latestId = eligibleLatestByConvId.get(convId)
      const entry = result.get(convId)
      if (latestId !== undefined && entry && Number(receipt.lastViewedPublicMessageId) >= latestId) {
        entry.readByCounterparty = true
      }
    }
  }

  return result
}

type RawSupportLatestRow = {
  ticketId: number
  id: number
  kind: string
  authorRole: string
  authorUserId: number | null
  senderType: string
  body: string
  createdAt: Date
  hasAttachments: boolean
}

/**
 * Batch-load latest public-only message preview and derived `readByCounterparty` for a page
 * of requester support tickets using at most 2 index-backed queries (zero N+1):
 * 1) `CROSS JOIN LATERAL (... WHERE visibility='public' ORDER BY id DESC LIMIT 1)`
 *    over `SupportTicketMessage_ticketId_visibility_id_idx`
 * 2) Verified `ConversationReceiptState` batch join for eligible `channel='merchant'` tickets only
 *    (strictly skipped for `channel='platform'`, kill-switch off, or ineligible/pre-cutoff latest rows)
 */
export async function loadSupportRequesterListSummariesBatch(
  db: ReadDb,
  input: {
    tickets: ReadonlyArray<{ id: number; channel: string; requesterUserId: number }>
    receiptsEnabled: boolean
    receiptEffectiveAt: Date
  },
): Promise<Map<number, ConversationListSummary<SupportLastMessagePreview>>> {
  const result = new Map<number, ConversationListSummary<SupportLastMessagePreview>>()
  const ticketById = new Map<number, { id: number; channel: string; requesterUserId: number }>()
  for (const ticket of input.tickets) {
    if (Number.isSafeInteger(ticket.id) && ticket.id > 0 && !ticketById.has(ticket.id)) {
      ticketById.set(ticket.id, ticket)
      result.set(ticket.id, { lastMessage: null, readByCounterparty: null })
    }
  }
  const ids = [...ticketById.keys()]
  if (ids.length === 0) return result

  const latestRows = await db.$queryRaw<RawSupportLatestRow[]>(buildSupportLatestPublicMessagesQuery(ids))

  const cutoffMs = input.receiptEffectiveAt.getTime()
  const eligibleLatestByTicketId = new Map<number, number>()

  for (const row of latestRows) {
    const ticketId = Number(row.ticketId)
    const ticket = ticketById.get(ticketId)
    if (!ticket) continue

    const messageId = Number(row.id)
    const kind: SupportLastMessagePreview['kind'] = row.kind === 'event' ? 'event' : 'message'
    const author: SupportLastMessagePreview['author'] =
      row.authorRole === 'admin'
        ? 'platform'
        : row.authorRole === 'system'
          ? 'system'
          : row.authorUserId === ticket.requesterUserId
            ? 'requester'
            : 'merchant'
    const senderType: SupportLastMessagePreview['senderType'] =
      row.senderType === 'ai'
        ? 'ai'
        : row.senderType === 'system'
          ? 'system'
          : 'human'
    const hasAttachments = Boolean(row.hasAttachments)
    const createdAt = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt)

    result.set(ticketId, {
      lastMessage: {
        id: messageId,
        kind,
        author,
        senderType,
        preview: formatSupportPreview(kind, row.body, hasAttachments),
        hasAttachments,
        createdAt,
      },
      readByCounterparty: null,
    })

    if (
      input.receiptsEnabled
      && ticket.channel === 'merchant'
      && kind === 'message'
      && row.authorRole === 'user'
      && senderType === 'human'
      && row.authorUserId === ticket.requesterUserId
      && createdAt.getTime() >= cutoffMs
    ) {
      eligibleLatestByTicketId.set(ticketId, messageId)
    }
  }

  const eligibleIds = [...eligibleLatestByTicketId.keys()]
  if (input.receiptsEnabled && eligibleIds.length > 0) {
    // Defense-in-depth batch join: platform tickets & rogue pointers can never yield `true`.
    const verifiedReceipts = await db.$queryRaw<Array<{ conversationId: number; lastViewedPublicMessageId: number }>>(
      buildSupportVerifiedReceiptsQuery(eligibleIds, input.receiptEffectiveAt),
    )
    for (const receipt of verifiedReceipts) {
      const ticketId = Number(receipt.conversationId)
      const latestId = eligibleLatestByTicketId.get(ticketId)
      const entry = result.get(ticketId)
      if (latestId !== undefined && entry && Number(receipt.lastViewedPublicMessageId) >= latestId) {
        entry.readByCounterparty = true
      }
    }
  }

  return result
}

export type MerchantSummaryActor = {
  userId: number
  merchantId: number
  memberRole: 'owner' | 'staff'
  staffId: number | null
}

type RawMerchantSupportAtomicPageRow = {
  totalCount: number
  ticketId: number | null
  requesterUserId: number | null
  authorized: boolean
  status: string | null
  receptionStatus: string | null
  claimedByUserId: number | null
  claimedByNickname: string | null
  claimedAt: Date | null
  claimExpiresAt: Date | null
  assigneeUserId: number | null
  assigneeStaffId: number | null
  assigneeNickname: string | null
  assignmentEpoch: number | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number | null
  escalatedAt: Date | null
  firstRespondedAt: Date | null
  lastActivityAt: Date | null
  resolvedAt: Date | null
  closedAt: Date | null
  id: number | null
  kind: string | null
  visibility: string | null
  authorRole: string | null
  authorUserId: number | null
  senderType: string | null
  body: string | null
  createdAt: Date | null
  hasAttachments: boolean | null
}

function toOptionalDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  return value instanceof Date ? value : new Date(value)
}

/**
 * Single-statement MVCC-atomic merchant after-sales list page query (`P0-01` + `P0-04` + `F4`).
 * Evaluates discoverability, view filter, exact cross-page `totalCount`, pagination,
 * live `canReadFullText` authorization + claim/assignee/timestamp columns, AND
 * `LEFT JOIN LATERAL` latest message preview inside ONE PostgreSQL statement snapshot.
 */
export function buildSupportMerchantAtomicListPageQuery(input: {
  actor: MerchantSummaryActor
  sharedReadEnabled: boolean
  view: SupportMerchantListView
  page: number
  pageSize: number
}): Prisma.Sql {
  const { actor, sharedReadEnabled, view, page, pageSize } = input
  const isOwnerOrShared = actor.memberRole === 'owner' || sharedReadEnabled
  const discoverableClause = isOwnerOrShared
    ? Prisma.sql`TRUE`
    : actor.staffId !== null
      ? Prisma.sql`(
          (t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${actor.userId})
          OR (t."status" IN ('open', 'waiting_requester') AND (t."receptionStatus" <> 'human_active' OR t."claimedByUserId" IS NULL))
          OR (t."assigneeUserId" = ${actor.userId} AND t."assigneeStaffId" = ${actor.staffId})
          OR (t."status" IN ('resolved', 'closed') AND t."lastHandledByUserId" = ${actor.userId} AND t."lastHandledStaffId" = ${actor.staffId})
        )`
      : Prisma.sql`(
          (t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${actor.userId})
          OR (t."status" IN ('open', 'waiting_requester') AND (t."receptionStatus" <> 'human_active' OR t."claimedByUserId" IS NULL))
        )`

  const viewClause = (() => {
    switch (view) {
      case 'active':
        return Prisma.sql`t."status" <> 'closed'`
      case 'waiting_human':
        return Prisma.sql`t."status" IN ('open', 'waiting_requester') AND t."receptionStatus" = 'waiting_human'`
      case 'claimed_by_me':
        return Prisma.sql`t."status" <> 'closed' AND t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${actor.userId}`
      case 'mine':
        return actor.memberRole === 'staff' && actor.staffId !== null
          ? Prisma.sql`t."status" <> 'closed' AND t."assigneeUserId" = ${actor.userId} AND t."assigneeStaffId" = ${actor.staffId}`
          : Prisma.sql`t."status" <> 'closed' AND t."assigneeUserId" = ${actor.userId}`
      case 'unassigned':
        return Prisma.sql`t."status" <> 'closed' AND t."assigneeUserId" IS NULL`
      case 'escalated':
        return Prisma.sql`t."status" <> 'closed' AND t."escalatedAt" IS NOT NULL`
      case 'closed':
        return Prisma.sql`t."status" = 'closed'`
      case 'all':
        return Prisma.sql`TRUE`
    }
  })()

  const orderByClause = view === 'closed' || view === 'all'
    ? Prisma.sql`ORDER BY e."lastActivityAt" DESC, e."id" DESC`
    : Prisma.sql`ORDER BY e."firstResponseDueAt" ASC, e."id" ASC`

  const authPredicate = isOwnerOrShared
    ? Prisma.sql`TRUE`
    : actor.staffId !== null
      ? Prisma.sql`(
          (t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${actor.userId})
          OR (t."assigneeUserId" = ${actor.userId} AND t."assigneeStaffId" = ${actor.staffId})
          OR (t."status" IN ('resolved', 'closed') AND t."lastHandledByUserId" = ${actor.userId} AND t."lastHandledStaffId" = ${actor.staffId})
        )`
      : Prisma.sql`(t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${actor.userId})`

  const offset = Math.max(0, (page - 1) * pageSize)

  return Prisma.sql`
    WITH eligible AS (
      SELECT t.*
      FROM "SupportTicket" t
      WHERE t."merchantId" = ${actor.merchantId}
        AND t."channel" = 'merchant'
        AND t."requesterUserId" <> ${actor.userId}
        AND (${discoverableClause})
        AND (${viewClause})
    ),
    total_cte AS (
      SELECT COUNT(*)::int AS "totalCount" FROM eligible
    ),
    paged AS (
      SELECT
        e.*,
        ROW_NUMBER() OVER (${orderByClause}) AS "sortIdx"
      FROM eligible e
      ${orderByClause}
      LIMIT ${pageSize}
      OFFSET ${offset}
    )
    SELECT
      tc."totalCount" AS "totalCount",
      t."id" AS "ticketId",
      t."requesterUserId" AS "requesterUserId",
      CASE WHEN t."id" IS NULL THEN FALSE ELSE (${authPredicate}) END AS "authorized",
      t."status" AS "status",
      t."receptionStatus" AS "receptionStatus",
      t."claimedByUserId" AS "claimedByUserId",
      cb."nickname" AS "claimedByNickname",
      t."claimedAt" AS "claimedAt",
      t."claimExpiresAt" AS "claimExpiresAt",
      t."assigneeUserId" AS "assigneeUserId",
      t."assigneeStaffId" AS "assigneeStaffId",
      asgn."nickname" AS "assigneeNickname",
      t."assignmentEpoch" AS "assignmentEpoch",
      t."lastHandledByUserId" AS "lastHandledByUserId",
      t."lastHandledStaffId" AS "lastHandledStaffId",
      t."claimEpoch" AS "claimEpoch",
      (t."escalatedAt" AT TIME ZONE 'UTC') AS "escalatedAt",
      (t."firstRespondedAt" AT TIME ZONE 'UTC') AS "firstRespondedAt",
      (t."lastActivityAt" AT TIME ZONE 'UTC') AS "lastActivityAt",
      (t."resolvedAt" AT TIME ZONE 'UTC') AS "resolvedAt",
      (t."closedAt" AT TIME ZONE 'UTC') AS "closedAt",
      m."id" AS "id",
      m."kind" AS "kind",
      m."visibility" AS "visibility",
      m."authorRole" AS "authorRole",
      m."authorUserId" AS "authorUserId",
      m."senderType" AS "senderType",
      m."body" AS "body",
      (m."createdAt" AT TIME ZONE 'UTC') AS "createdAt",
      CASE
        WHEN m."id" IS NULL THEN NULL
        ELSE EXISTS (SELECT 1 FROM "SupportTicketAttachment" a WHERE a."messageId" = m."id")
      END AS "hasAttachments"
    FROM total_cte tc
    LEFT JOIN paged t ON TRUE
    LEFT JOIN "User" cb ON cb."id" = t."claimedByUserId"
    LEFT JOIN "User" asgn ON asgn."id" = t."assigneeUserId"
    LEFT JOIN LATERAL (
      SELECT
        sm."id",
        sm."kind",
        sm."visibility",
        sm."authorRole",
        sm."authorUserId",
        sm."senderType",
        sm."body",
        sm."createdAt"
      FROM "SupportTicketMessage" sm
      WHERE sm."ticketId" = t."id"
        AND sm."visibility" IN ('public', 'merchant_internal')
        AND (${authPredicate})
      ORDER BY sm."id" DESC
      LIMIT 1
    ) m ON t."id" IS NOT NULL
    ORDER BY t."sortIdx" ASC
  `
}

export async function loadSupportMerchantListPageAtomic(
  db: ReadDb,
  input: {
    actor: MerchantSummaryActor
    sharedReadEnabled: boolean
    view: SupportMerchantListView
    page: number
    pageSize: number
  },
): Promise<MerchantAtomicListPage<MerchantSupportLastMessagePreview, MerchantSupportLiveAuthSnapshot>> {
  const rawRows = await db.$queryRaw<RawMerchantSupportAtomicPageRow[]>(
    buildSupportMerchantAtomicListPageQuery(input),
  )
  const total = rawRows.length > 0 ? Number(rawRows[0].totalCount) : 0
  const rows: Array<MerchantAtomicListPageRow<MerchantSupportLastMessagePreview, MerchantSupportLiveAuthSnapshot>> = []

  for (const row of rawRows) {
    if (row.ticketId === null || row.status === null || row.receptionStatus === null || row.lastActivityAt === null) {
      continue
    }
    const ticketId = Number(row.ticketId)
    const authorized = Boolean(row.authorized)
    const liveAuth: MerchantSupportLiveAuthSnapshot = {
      status: row.status,
      receptionStatus: row.receptionStatus,
      claimedByUserId: row.claimedByUserId !== null ? Number(row.claimedByUserId) : null,
      claimedByNickname: row.claimedByNickname ?? null,
      claimedAt: toOptionalDate(row.claimedAt),
      claimExpiresAt: toOptionalDate(row.claimExpiresAt),
      assigneeUserId: row.assigneeUserId !== null ? Number(row.assigneeUserId) : null,
      assigneeStaffId: row.assigneeStaffId !== null ? Number(row.assigneeStaffId) : null,
      assigneeNickname: row.assigneeNickname ?? null,
      assignmentEpoch: Number(row.assignmentEpoch ?? 0),
      lastHandledByUserId: row.lastHandledByUserId !== null ? Number(row.lastHandledByUserId) : null,
      lastHandledStaffId: row.lastHandledStaffId !== null ? Number(row.lastHandledStaffId) : null,
      claimEpoch: Number(row.claimEpoch ?? 0),
      escalatedAt: toOptionalDate(row.escalatedAt),
      firstRespondedAt: toOptionalDate(row.firstRespondedAt),
      lastActivityAt: toOptionalDate(row.lastActivityAt)!,
      resolvedAt: toOptionalDate(row.resolvedAt),
      closedAt: toOptionalDate(row.closedAt),
    }

    let lastMessage: MerchantSupportLastMessagePreview | null = null
    if (authorized && row.id !== null && row.createdAt !== null) {
      const kind: MerchantSupportLastMessagePreview['kind'] = row.kind === 'event' ? 'event' : 'message'
      const visibility: MerchantSupportLastMessagePreview['visibility'] =
        row.visibility === 'merchant_internal' ? 'merchant_internal' : 'public'
      const author: MerchantSupportLastMessagePreview['author'] =
        row.authorUserId === Number(row.requesterUserId)
          ? 'buyer'
          : row.authorRole === 'admin'
            ? 'platform'
            : row.authorRole === 'system'
              ? 'system'
              : 'merchant'
      const senderType: MerchantSupportLastMessagePreview['senderType'] =
        row.senderType === 'ai'
          ? 'ai'
          : row.senderType === 'system'
            ? 'system'
            : 'human'
      const hasAttachments = Boolean(row.hasAttachments)
      const createdAt = toOptionalDate(row.createdAt)!
      const rawPreview = formatSupportPreview(kind, row.body ?? '', hasAttachments)
      const preview =
        visibility === 'merchant_internal'
          ? normalizePreviewText(rawPreview ? `[店内备注] ${rawPreview}` : '[店内备注]')
          : rawPreview
      lastMessage = {
        id: Number(row.id),
        kind,
        visibility,
        author,
        senderType,
        preview,
        hasAttachments,
        createdAt,
      }
    }

    rows.push({
      id: ticketId,
      authorized,
      lastMessage,
      liveAuth,
    })
  }

  return { total, rows }
}

type RawMerchantPreSalesAtomicPageRow = {
  totalCount: number
  conversationId: number | null
  authorized: boolean
  status: string | null
  closeReason: string | null
  sourceProductId: number | null
  sourceProductName: string | null
  sourceProductImageUrl: string | null
  sourceProductPrice: number | null
  sourceProductStatus: string | null
  sourceProductArchivedAt: Date | null
  receptionStatus: string | null
  claimedByUserId: number | null
  claimedByNickname: string | null
  claimedAt: Date | null
  claimExpiresAt: Date | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number | null
  closedAt: Date | null
  graceCloseAt: Date | null
  lastActivityAt: Date | null
  id: number | null
  kind: string | null
  authorRole: string | null
  senderType: string | null
  body: string | null
  createdAt: Date | null
  contextProductName: string | null
}

/**
 * Single-statement MVCC-atomic merchant pre-sales list page query (`P0-01` + `P0-04` + `F4`).
 * Evaluates discoverability (with `logicallyClosedGroupIds`), view filter, exact cross-page
 * `totalCount`, pagination, live `canReadFullText` authorization + claim/timestamp columns,
 * AND `LEFT JOIN LATERAL` latest message preview inside ONE PostgreSQL statement snapshot.
 */
export function buildPreSalesMerchantAtomicListPageQuery(input: {
  actor: MerchantSummaryActor
  sharedReadEnabled: boolean
  logicallyClosedGroupIds: readonly number[]
  view: PreSalesMerchantListView
  page: number
  pageSize: number
}): Prisma.Sql {
  const { actor, sharedReadEnabled, logicallyClosedGroupIds, view, page, pageSize } = input
  const isOwnerOrShared = actor.memberRole === 'owner' || sharedReadEnabled
  const hasClosedGroups = logicallyClosedGroupIds.length > 0
  const closedGroupIds = [...logicallyClosedGroupIds]
  const notLogicallyClosedClause = hasClosedGroups
    ? Prisma.sql`NOT (c."servicePeriodGroupId" = ANY(${closedGroupIds}::int[]))`
    : Prisma.sql`TRUE`
  const terminalClause = hasClosedGroups
    ? Prisma.sql`(c."status" = 'closed' OR c."servicePeriodGroupId" = ANY(${closedGroupIds}::int[]))`
    : Prisma.sql`c."status" = 'closed'`

  const discoverableClause = isOwnerOrShared
    ? Prisma.sql`TRUE`
    : actor.staffId !== null
      ? Prisma.sql`(
          (c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${actor.userId})
          OR (c."status" IN ('open', 'grace') AND (${notLogicallyClosedClause}) AND (c."receptionStatus" <> 'human_active' OR c."claimedByUserId" IS NULL))
          OR ((${terminalClause}) AND c."lastHandledByUserId" = ${actor.userId} AND c."lastHandledStaffId" = ${actor.staffId})
        )`
      : Prisma.sql`(
          (c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${actor.userId})
          OR (c."status" IN ('open', 'grace') AND (${notLogicallyClosedClause}) AND (c."receptionStatus" <> 'human_active' OR c."claimedByUserId" IS NULL))
        )`

  const viewClause = (() => {
    switch (view) {
      case 'active':
        return Prisma.sql`c."status" IN ('open', 'grace') AND (${notLogicallyClosedClause})`
      case 'waiting_human':
        return Prisma.sql`c."status" IN ('open', 'grace') AND (${notLogicallyClosedClause}) AND c."receptionStatus" = 'waiting_human'`
      case 'mine':
        return Prisma.sql`c."status" IN ('open', 'grace') AND (${notLogicallyClosedClause}) AND c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${actor.userId}`
      case 'closed':
        return terminalClause
      case 'all':
        return Prisma.sql`TRUE`
    }
  })()

  const authPredicate = isOwnerOrShared
    ? Prisma.sql`TRUE`
    : actor.staffId !== null
      ? Prisma.sql`(
          (c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${actor.userId})
          OR ((${terminalClause}) AND c."lastHandledByUserId" = ${actor.userId} AND c."lastHandledStaffId" = ${actor.staffId})
        )`
      : Prisma.sql`(c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${actor.userId})`

  const offset = Math.max(0, (page - 1) * pageSize)

  return Prisma.sql`
    WITH eligible AS (
      SELECT c.*
      FROM "PreSalesConversation" c
      WHERE c."merchantId" = ${actor.merchantId}
        AND c."buyerUserId" <> ${actor.userId}
        AND (${discoverableClause})
        AND (${viewClause})
    ),
    total_cte AS (
      SELECT COUNT(*)::int AS "totalCount" FROM eligible
    ),
    paged AS (
      SELECT
        e.*,
        ROW_NUMBER() OVER (ORDER BY e."lastActivityAt" DESC, e."id" DESC) AS "sortIdx"
      FROM eligible e
      ORDER BY e."lastActivityAt" DESC, e."id" DESC
      LIMIT ${pageSize}
      OFFSET ${offset}
    )
    SELECT
      tc."totalCount" AS "totalCount",
      c."id" AS "conversationId",
      CASE WHEN c."id" IS NULL THEN FALSE ELSE (${authPredicate}) END AS "authorized",
      c."status" AS "status",
      c."closeReason" AS "closeReason",
      c."sourceProductId" AS "sourceProductId",
      sp."name" AS "sourceProductName",
      sp."imageUrl" AS "sourceProductImageUrl",
      sp."price" AS "sourceProductPrice",
      sp."status" AS "sourceProductStatus",
      (sp."archivedAt" AT TIME ZONE 'UTC') AS "sourceProductArchivedAt",
      c."receptionStatus" AS "receptionStatus",
      c."claimedByUserId" AS "claimedByUserId",
      cb."nickname" AS "claimedByNickname",
      c."claimedAt" AS "claimedAt",
      c."claimExpiresAt" AS "claimExpiresAt",
      c."lastHandledByUserId" AS "lastHandledByUserId",
      c."lastHandledStaffId" AS "lastHandledStaffId",
      c."claimEpoch" AS "claimEpoch",
      c."closedAt" AS "closedAt",
      c."graceCloseAt" AS "graceCloseAt",
      c."lastActivityAt" AS "lastActivityAt",
      m."id" AS "id",
      m."kind" AS "kind",
      m."authorRole" AS "authorRole",
      m."senderType" AS "senderType",
      m."body" AS "body",
      m."createdAt" AS "createdAt",
      p."name" AS "contextProductName"
    FROM total_cte tc
    LEFT JOIN paged c ON TRUE
    LEFT JOIN "User" cb ON cb."id" = c."claimedByUserId"
    LEFT JOIN "Product" sp ON sp."id" = c."sourceProductId"
    LEFT JOIN LATERAL (
      SELECT
        pm."id",
        pm."kind",
        pm."authorRole",
        pm."senderType",
        pm."body",
        pm."createdAt",
        pm."contextProductIdSnapshot"
      FROM "PreSalesMessage" pm
      WHERE pm."conversationId" = c."id"
        AND (${authPredicate})
      ORDER BY pm."id" DESC
      LIMIT 1
    ) m ON c."id" IS NOT NULL
    LEFT JOIN "Product" p ON p."id" = m."contextProductIdSnapshot"
    ORDER BY c."sortIdx" ASC
  `
}

export async function loadPreSalesMerchantListPageAtomic(
  db: ReadDb,
  input: {
    actor: MerchantSummaryActor
    sharedReadEnabled: boolean
    logicallyClosedGroupIds: readonly number[]
    view: PreSalesMerchantListView
    page: number
    pageSize: number
  },
): Promise<MerchantAtomicListPage<MerchantPreSalesLastMessagePreview, MerchantPreSalesLiveAuthSnapshot>> {
  const rawRows = await db.$queryRaw<RawMerchantPreSalesAtomicPageRow[]>(
    buildPreSalesMerchantAtomicListPageQuery(input),
  )
  const total = rawRows.length > 0 ? Number(rawRows[0].totalCount) : 0
  const rows: Array<MerchantAtomicListPageRow<MerchantPreSalesLastMessagePreview, MerchantPreSalesLiveAuthSnapshot>> = []

  for (const row of rawRows) {
    if (row.conversationId === null || row.status === null || row.receptionStatus === null || row.lastActivityAt === null) {
      continue
    }
    const conversationId = Number(row.conversationId)
    const authorized = Boolean(row.authorized)
    const sourceProductId = row.sourceProductId !== null ? Number(row.sourceProductId) : null
    const liveAuth: MerchantPreSalesLiveAuthSnapshot = {
      status: row.status,
      closeReason: row.closeReason ?? null,
      sourceProductId,
      sourceProduct:
        sourceProductId !== null && row.sourceProductName !== null && row.sourceProductPrice !== null && row.sourceProductStatus !== null
          ? {
              id: sourceProductId,
              name: row.sourceProductName,
              imageUrl: row.sourceProductImageUrl ?? null,
              price: Number(row.sourceProductPrice),
              status: row.sourceProductStatus,
              archivedAt: toOptionalDate(row.sourceProductArchivedAt),
            }
          : null,
      receptionStatus: row.receptionStatus,
      claimedByUserId: row.claimedByUserId !== null ? Number(row.claimedByUserId) : null,
      claimedByNickname: row.claimedByNickname ?? null,
      claimedAt: toOptionalDate(row.claimedAt),
      claimExpiresAt: toOptionalDate(row.claimExpiresAt),
      lastHandledByUserId: row.lastHandledByUserId !== null ? Number(row.lastHandledByUserId) : null,
      lastHandledStaffId: row.lastHandledStaffId !== null ? Number(row.lastHandledStaffId) : null,
      claimEpoch: Number(row.claimEpoch ?? 0),
      closedAt: toOptionalDate(row.closedAt),
      graceCloseAt: toOptionalDate(row.graceCloseAt),
      lastActivityAt: toOptionalDate(row.lastActivityAt)!,
    }

    let lastMessage: MerchantPreSalesLastMessagePreview | null = null
    if (authorized && row.id !== null && row.createdAt !== null) {
      const kind: MerchantPreSalesLastMessagePreview['kind'] =
        row.kind === 'product_card'
          ? 'product_card'
          : row.kind === 'event'
            ? 'event'
            : 'message'
      const author: MerchantPreSalesLastMessagePreview['author'] =
        row.authorRole === 'buyer'
          ? 'buyer'
          : row.authorRole === 'merchant'
            ? 'merchant'
            : 'system'
      const senderType: MerchantPreSalesLastMessagePreview['senderType'] =
        row.senderType === 'ai'
          ? 'ai'
          : row.senderType === 'system'
            ? 'system'
            : 'human'
      lastMessage = {
        id: Number(row.id),
        kind,
        author,
        senderType,
        preview: formatPreSalesPreview(kind, row.body ?? '', row.contextProductName),
        hasAttachments: false,
        createdAt: toOptionalDate(row.createdAt)!,
      }
    }

    rows.push({
      id: conversationId,
      authorized,
      lastMessage,
      liveAuth,
    })
  }

  return { total, rows }
}
