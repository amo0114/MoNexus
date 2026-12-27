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
  assigneeUserId: number | null
  assigneeStaffId: number | null
  assignmentEpoch: number
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
  escalatedAt: Date | null
}

export type MerchantPreSalesLiveAuthSnapshot = {
  status: string
  receptionStatus: string
  claimedByUserId: number | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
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

type RawMerchantSupportLatestRow = {
  ticketId: number
  requesterUserId: number
  authorized: boolean
  status: string
  receptionStatus: string
  claimedByUserId: number | null
  assigneeUserId: number | null
  assigneeStaffId: number | null
  assignmentEpoch: number
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
  escalatedAt: Date | null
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

/**
 * Single-statement MVCC-consistent merchant after-sales latest-message & live-auth query (`P0-01` + `P0-04`).
 * Evaluates exact `canReadFullText` authorization predicates on `SupportTicket` in the
 * SAME PostgreSQL statement snapshot as the `LEFT JOIN LATERAL` latest message read AND
 * returns the live authorization columns so list serialization can never pair a denied preview
 * with stale `viewerAccess.canReadFullText: true`.
 */
export function buildSupportMerchantAuthorizedLatestMessagesQuery(input: {
  ids: number[]
  actor: MerchantSummaryActor
  sharedReadEnabled: boolean
}): Prisma.Sql {
  const isOwnerOrShared = input.actor.memberRole === 'owner' || input.sharedReadEnabled
  const authPredicate = isOwnerOrShared
    ? Prisma.sql`TRUE`
    : input.actor.staffId !== null
      ? Prisma.sql`(
          (t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${input.actor.userId})
          OR (t."assigneeUserId" = ${input.actor.userId} AND t."assigneeStaffId" = ${input.actor.staffId})
          OR (t."status" IN ('resolved', 'closed') AND t."lastHandledByUserId" = ${input.actor.userId} AND t."lastHandledStaffId" = ${input.actor.staffId})
        )`
      : Prisma.sql`(t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${input.actor.userId})`

  return Prisma.sql`
    SELECT
      t."id" AS "ticketId",
      t."requesterUserId" AS "requesterUserId",
      (${authPredicate}) AS "authorized",
      t."status" AS "status",
      t."receptionStatus" AS "receptionStatus",
      t."claimedByUserId" AS "claimedByUserId",
      t."assigneeUserId" AS "assigneeUserId",
      t."assigneeStaffId" AS "assigneeStaffId",
      t."assignmentEpoch" AS "assignmentEpoch",
      t."lastHandledByUserId" AS "lastHandledByUserId",
      t."lastHandledStaffId" AS "lastHandledStaffId",
      t."claimEpoch" AS "claimEpoch",
      (t."escalatedAt" AT TIME ZONE 'UTC') AS "escalatedAt",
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
    FROM unnest(${input.ids}::int[]) AS req("ticketId")
    INNER JOIN "SupportTicket" t
      ON t."id" = req."ticketId"
      AND t."merchantId" = ${input.actor.merchantId}
      AND t."channel" = 'merchant'
      AND t."requesterUserId" <> ${input.actor.userId}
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
        AND ${authPredicate}
      ORDER BY sm."id" DESC
      LIMIT 1
    ) m ON TRUE
  `
}

/**
 * Batch-load latest merchant-visible message previews & same-snapshot live auth state strictly
 * for rows where the actor holds live `canReadFullText` in the exact same SQL MVCC snapshot.
 */
export async function loadSupportMerchantListSummariesBatch(
  db: ReadDb,
  input: {
    ticketIds: readonly number[]
    actor: MerchantSummaryActor
    sharedReadEnabled: boolean
  },
): Promise<Map<number, MerchantAuthorizedListSummary<MerchantSupportLastMessagePreview, MerchantSupportLiveAuthSnapshot>>> {
  const result = new Map<
    number,
    MerchantAuthorizedListSummary<MerchantSupportLastMessagePreview, MerchantSupportLiveAuthSnapshot>
  >()
  const ids: number[] = []
  for (const id of input.ticketIds) {
    if (Number.isSafeInteger(id) && id > 0 && !result.has(id)) {
      ids.push(id)
      result.set(id, { authorized: false, lastMessage: null })
    }
  }
  if (ids.length === 0) return result

  const rows = await db.$queryRaw<RawMerchantSupportLatestRow[]>(
    buildSupportMerchantAuthorizedLatestMessagesQuery({
      ids,
      actor: input.actor,
      sharedReadEnabled: input.sharedReadEnabled,
    }),
  )

  for (const row of rows) {
    const ticketId = Number(row.ticketId)
    const authorized = Boolean(row.authorized)
    const liveAuth: MerchantSupportLiveAuthSnapshot = {
      status: row.status,
      receptionStatus: row.receptionStatus,
      claimedByUserId: row.claimedByUserId !== null ? Number(row.claimedByUserId) : null,
      assigneeUserId: row.assigneeUserId !== null ? Number(row.assigneeUserId) : null,
      assigneeStaffId: row.assigneeStaffId !== null ? Number(row.assigneeStaffId) : null,
      assignmentEpoch: Number(row.assignmentEpoch),
      lastHandledByUserId: row.lastHandledByUserId !== null ? Number(row.lastHandledByUserId) : null,
      lastHandledStaffId: row.lastHandledStaffId !== null ? Number(row.lastHandledStaffId) : null,
      claimEpoch: Number(row.claimEpoch),
      escalatedAt: row.escalatedAt ? (row.escalatedAt instanceof Date ? row.escalatedAt : new Date(row.escalatedAt)) : null,
    }
    if (!authorized || row.id === null || row.createdAt === null) {
      result.set(ticketId, { authorized, lastMessage: null, liveAuth })
      continue
    }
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
    const createdAt = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt)
    const rawPreview = formatSupportPreview(kind, row.body ?? '', hasAttachments)
    const preview =
      visibility === 'merchant_internal'
        ? normalizePreviewText(rawPreview ? `[店内备注] ${rawPreview}` : '[店内备注]')
        : rawPreview

    result.set(ticketId, {
      authorized: true,
      liveAuth,
      lastMessage: {
        id: Number(row.id),
        kind,
        visibility,
        author,
        senderType,
        preview,
        hasAttachments,
        createdAt,
      },
    })
  }

  return result
}

type RawMerchantPreSalesLatestRow = {
  conversationId: number
  authorized: boolean
  status: string
  receptionStatus: string
  claimedByUserId: number | null
  lastHandledByUserId: number | null
  lastHandledStaffId: number | null
  claimEpoch: number
  id: number | null
  kind: string | null
  authorRole: string | null
  senderType: string | null
  body: string | null
  createdAt: Date | null
  contextProductName: string | null
}

/**
 * Single-statement MVCC-consistent merchant pre-sales latest-message & live-auth query (`P0-01` + `P0-04`).
 * Evaluates exact `canReadFullText` authorization predicates on `PreSalesConversation`
 * (including `logicallyClosedGroupIds`) in the SAME PostgreSQL statement snapshot as
 * the `LEFT JOIN LATERAL` latest message read AND returns live authorization columns.
 */
export function buildPreSalesMerchantAuthorizedLatestMessagesQuery(input: {
  ids: number[]
  actor: MerchantSummaryActor
  sharedReadEnabled: boolean
  logicallyClosedGroupIds: readonly number[]
}): Prisma.Sql {
  const isOwnerOrShared = input.actor.memberRole === 'owner' || input.sharedReadEnabled
  const terminalClause =
    input.logicallyClosedGroupIds.length > 0
      ? Prisma.sql`(c."status" = 'closed' OR c."servicePeriodGroupId" = ANY(${[...input.logicallyClosedGroupIds]}::int[]))`
      : Prisma.sql`c."status" = 'closed'`
  const authPredicate = isOwnerOrShared
    ? Prisma.sql`TRUE`
    : input.actor.staffId !== null
      ? Prisma.sql`(
          (c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${input.actor.userId})
          OR (${terminalClause} AND c."lastHandledByUserId" = ${input.actor.userId} AND c."lastHandledStaffId" = ${input.actor.staffId})
        )`
      : Prisma.sql`(c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${input.actor.userId})`

  return Prisma.sql`
    SELECT
      c."id" AS "conversationId",
      (${authPredicate}) AS "authorized",
      c."status" AS "status",
      c."receptionStatus" AS "receptionStatus",
      c."claimedByUserId" AS "claimedByUserId",
      c."lastHandledByUserId" AS "lastHandledByUserId",
      c."lastHandledStaffId" AS "lastHandledStaffId",
      c."claimEpoch" AS "claimEpoch",
      m."id" AS "id",
      m."kind" AS "kind",
      m."authorRole" AS "authorRole",
      m."senderType" AS "senderType",
      m."body" AS "body",
      m."createdAt" AS "createdAt",
      p."name" AS "contextProductName"
    FROM unnest(${input.ids}::int[]) AS req("conversationId")
    INNER JOIN "PreSalesConversation" c
      ON c."id" = req."conversationId"
      AND c."merchantId" = ${input.actor.merchantId}
      AND c."buyerUserId" <> ${input.actor.userId}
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
        AND ${authPredicate}
      ORDER BY pm."id" DESC
      LIMIT 1
    ) m ON TRUE
    LEFT JOIN "Product" p ON p."id" = m."contextProductIdSnapshot"
  `
}

/**
 * Batch-load latest pre-sales message previews & same-snapshot live auth state strictly
 * for rows where the actor holds live `canReadFullText` in the exact same SQL MVCC snapshot.
 */
export async function loadPreSalesMerchantListSummariesBatch(
  db: ReadDb,
  input: {
    conversationIds: readonly number[]
    actor: MerchantSummaryActor
    sharedReadEnabled: boolean
    logicallyClosedGroupIds: readonly number[]
  },
): Promise<Map<number, MerchantAuthorizedListSummary<MerchantPreSalesLastMessagePreview, MerchantPreSalesLiveAuthSnapshot>>> {
  const result = new Map<
    number,
    MerchantAuthorizedListSummary<MerchantPreSalesLastMessagePreview, MerchantPreSalesLiveAuthSnapshot>
  >()
  const ids: number[] = []
  for (const id of input.conversationIds) {
    if (Number.isSafeInteger(id) && id > 0 && !result.has(id)) {
      ids.push(id)
      result.set(id, { authorized: false, lastMessage: null })
    }
  }
  if (ids.length === 0) return result

  const rows = await db.$queryRaw<RawMerchantPreSalesLatestRow[]>(
    buildPreSalesMerchantAuthorizedLatestMessagesQuery({
      ids,
      actor: input.actor,
      sharedReadEnabled: input.sharedReadEnabled,
      logicallyClosedGroupIds: input.logicallyClosedGroupIds,
    }),
  )

  for (const row of rows) {
    const conversationId = Number(row.conversationId)
    const authorized = Boolean(row.authorized)
    const liveAuth: MerchantPreSalesLiveAuthSnapshot = {
      status: row.status,
      receptionStatus: row.receptionStatus,
      claimedByUserId: row.claimedByUserId !== null ? Number(row.claimedByUserId) : null,
      lastHandledByUserId: row.lastHandledByUserId !== null ? Number(row.lastHandledByUserId) : null,
      lastHandledStaffId: row.lastHandledStaffId !== null ? Number(row.lastHandledStaffId) : null,
      claimEpoch: Number(row.claimEpoch),
    }
    if (!authorized || row.id === null || row.createdAt === null) {
      result.set(conversationId, { authorized, lastMessage: null, liveAuth })
      continue
    }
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
    const createdAt = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt)

    result.set(conversationId, {
      authorized: true,
      liveAuth,
      lastMessage: {
        id: Number(row.id),
        kind,
        author,
        senderType,
        preview: formatPreSalesPreview(kind, row.body ?? '', row.contextProductName),
        hasAttachments: false,
        createdAt,
      },
    })
  }

  return result
}
