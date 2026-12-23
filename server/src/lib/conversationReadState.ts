import type { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'

export type ReadStateParticipantRole = 'buyer' | 'merchant' | 'admin'
export type ReadStateConversationType = 'pre_sales' | 'support'
export type ReadReceiptSide = 'merchant'

export type PeerReadReceipt = {
  lastReadMessageId: number
}

type ReadDb = Pick<Prisma.TransactionClient, '$queryRaw'> | typeof prisma

/**
 * Atomically advance a participant's personal unread cursor using a conditional
 * upsert so out-of-order multi-device submissions never roll `lastReadMessageId`
 * backwards, no-op replays avoid heap writes, and callers receive an exact
 * `advanced` flag to suppress no-op `cs.sync` signals (E2 / D4).
 */
export async function upsertReadCursorMonotonic(
  db: ReadDb,
  input: {
    principalUserId: number
    participantRole: ReadStateParticipantRole
    conversationType: ReadStateConversationType
    conversationId: number
    clampedLastReadMessageId: number
    now?: Date
  },
): Promise<{ lastReadMessageId: number; lastReadAt: Date; advanced: boolean }> {
  const now = input.now ?? new Date()
  const clamped = Math.max(0, Math.floor(input.clampedLastReadMessageId))
  const rows = await db.$queryRaw<Array<{ lastReadMessageId: number; lastReadAt: Date }>>`
    INSERT INTO "ConversationReadState" (
      "principalUserId",
      "participantRole",
      "conversationType",
      "conversationId",
      "lastReadMessageId",
      "lastReadAt",
      "updatedAt"
    )
    VALUES (
      ${input.principalUserId},
      ${input.participantRole},
      ${input.conversationType},
      ${input.conversationId},
      ${clamped},
      ${now},
      ${now}
    )
    ON CONFLICT ("principalUserId", "participantRole", "conversationType", "conversationId")
    DO UPDATE SET
      "lastReadMessageId" = EXCLUDED."lastReadMessageId",
      "lastReadAt" = EXCLUDED."lastReadAt",
      "updatedAt" = EXCLUDED."updatedAt"
    WHERE "ConversationReadState"."lastReadMessageId" < EXCLUDED."lastReadMessageId"
    RETURNING "lastReadMessageId", "lastReadAt"
  `
  if (rows.length > 0) {
    return {
      lastReadMessageId: rows[0].lastReadMessageId,
      lastReadAt: rows[0].lastReadAt,
      advanced: clamped > 0,
    }
  }

  const existing = await db.$queryRaw<Array<{ lastReadMessageId: number; lastReadAt: Date }>>`
    SELECT "lastReadMessageId", "lastReadAt"
    FROM "ConversationReadState"
    WHERE "principalUserId" = ${input.principalUserId}
      AND "participantRole" = ${input.participantRole}
      AND "conversationType" = ${input.conversationType}
      AND "conversationId" = ${input.conversationId}
  `
  if (existing.length > 0) {
    return {
      lastReadMessageId: existing[0].lastReadMessageId,
      lastReadAt: existing[0].lastReadAt,
      advanced: false,
    }
  }
  return { lastReadMessageId: clamped, lastReadAt: now, advanced: false }
}

/**
 * Atomically advance a shop-level public read receipt watermark in
 * `ConversationReceiptState`. Caller MUST have already validated that
 * `targetMessageId` points to an exact eligible post-cutoff buyer human public
 * message in the same merchant conversation. Returns `advanced: true` strictly
 * once per monotonic step so multi-staff concurrent views emit at most one
 * targeted buyer `cs.sync`.
 */
export async function upsertPublicReceiptMonotonic(
  db: ReadDb,
  input: {
    conversationType: ReadStateConversationType
    conversationId: number
    targetMessageId: number
    readerSide?: ReadReceiptSide
    now?: Date
  },
): Promise<{ lastViewedPublicMessageId: number; updatedAt: Date | null; advanced: boolean }> {
  const side: ReadReceiptSide = input.readerSide ?? 'merchant'
  const target = Math.floor(input.targetMessageId)
  if (!Number.isSafeInteger(target) || target <= 0) {
    const existing = await getPublicReceiptMessageId(db, input.conversationType, input.conversationId, side)
    return { lastViewedPublicMessageId: existing ?? 0, updatedAt: null, advanced: false }
  }

  const now = input.now ?? new Date()
  const rows = await db.$queryRaw<Array<{ lastViewedPublicMessageId: number; updatedAt: Date }>>`
    INSERT INTO "ConversationReceiptState" (
      "conversationType",
      "conversationId",
      "readerSide",
      "lastViewedPublicMessageId",
      "updatedAt"
    )
    VALUES (
      ${input.conversationType},
      ${input.conversationId},
      ${side},
      ${target},
      ${now}
    )
    ON CONFLICT ("conversationType", "readerSide", "conversationId")
    DO UPDATE SET
      "lastViewedPublicMessageId" = EXCLUDED."lastViewedPublicMessageId",
      "updatedAt" = EXCLUDED."updatedAt"
    WHERE "ConversationReceiptState"."lastViewedPublicMessageId" < EXCLUDED."lastViewedPublicMessageId"
    RETURNING "lastViewedPublicMessageId", "updatedAt"
  `
  if (rows.length > 0) {
    return {
      lastViewedPublicMessageId: rows[0].lastViewedPublicMessageId,
      updatedAt: rows[0].updatedAt,
      advanced: true,
    }
  }

  const existing = await db.$queryRaw<Array<{ lastViewedPublicMessageId: number; updatedAt: Date }>>`
    SELECT "lastViewedPublicMessageId", "updatedAt"
    FROM "ConversationReceiptState"
    WHERE "conversationType" = ${input.conversationType}
      AND "readerSide" = ${side}
      AND "conversationId" = ${input.conversationId}
  `
  if (existing.length > 0) {
    return {
      lastViewedPublicMessageId: existing[0].lastViewedPublicMessageId,
      updatedAt: existing[0].updatedAt,
      advanced: false,
    }
  }
  return { lastViewedPublicMessageId: 0, updatedAt: null, advanced: false }
}

/** Read one conversation's shop-level public receipt watermark (null when unset or 0). */
export async function getPublicReceiptMessageId(
  db: ReadDb,
  conversationType: ReadStateConversationType,
  conversationId: number,
  readerSide: ReadReceiptSide = 'merchant',
): Promise<number | null> {
  const rows = await db.$queryRaw<Array<{ lastViewedPublicMessageId: number }>>`
    SELECT "lastViewedPublicMessageId"
    FROM "ConversationReceiptState"
    WHERE "conversationType" = ${conversationType}
      AND "readerSide" = ${readerSide}
      AND "conversationId" = ${conversationId}
  `
  const value = rows[0]?.lastViewedPublicMessageId ?? 0
  return value > 0 ? value : null
}

/** Batch-read shop-level public receipt watermarks using the leading unique index. */
export async function getPublicReceiptMessageIdsBatch(
  db: ReadDb,
  conversationType: ReadStateConversationType,
  conversationIds: readonly number[],
  readerSide: ReadReceiptSide = 'merchant',
): Promise<Map<number, number>> {
  const ids = [...new Set(conversationIds.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const result = new Map<number, number>()
  if (ids.length === 0) return result

  const rows = await db.$queryRaw<Array<{ conversationId: number; lastViewedPublicMessageId: number }>>`
    SELECT "conversationId", "lastViewedPublicMessageId"
    FROM "ConversationReceiptState"
    WHERE "conversationType" = ${conversationType}
      AND "readerSide" = ${readerSide}
      AND "conversationId" = ANY(${ids}::int[])
      AND "lastViewedPublicMessageId" > 0
  `
  for (const row of rows) {
    result.set(Number(row.conversationId), Number(row.lastViewedPublicMessageId))
  }
  return result
}

/**
 * AG-01 compliant per-conversation unread counts for `PreSalesMessage`
 * (no visibility column; persisted authorRole in {'buyer','merchant','system'}).
 */
export async function countPreSalesUnreadByConversationIds(
  db: ReadDb,
  principalUserId: number,
  participantRole: 'buyer' | 'merchant',
  conversationIds: readonly number[],
): Promise<Map<number, number>> {
  const ids = [...new Set(conversationIds.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const result = new Map<number, number>()
  if (ids.length === 0) return result

  const targetAuthorRole = participantRole === 'buyer' ? 'merchant' : 'buyer'
  const rows = await db.$queryRaw<Array<{ conversationId: number; unreadCount: bigint }>>`
    SELECT m."conversationId" AS "conversationId", COUNT(*)::bigint AS "unreadCount"
    FROM "PreSalesMessage" m
    LEFT JOIN "ConversationReadState" r
      ON r."principalUserId" = ${principalUserId}
      AND r."participantRole" = ${participantRole}
      AND r."conversationType" = 'pre_sales'
      AND r."conversationId" = m."conversationId"
    WHERE m."conversationId" = ANY(${ids}::int[])
      AND m."kind" = 'message'
      AND m."authorRole" = ${targetAuthorRole}
      AND m."id" > COALESCE(r."lastReadMessageId", 0)
    GROUP BY m."conversationId"
  `
  for (const row of rows) {
    result.set(Number(row.conversationId), Number(row.unreadCount))
  }
  return result
}

/**
 * AG-01 compliant per-ticket unread counts for `SupportTicketMessage` using
 * exact persisted visibility & authorRole predicates (E2):
 * - buyer (requester, including merchant-requester platform tickets):
 *   visibility='public' AND authorRole<>'system' AND authorUserId IS DISTINCT FROM principalUserId
 * - merchant (channel='merchant', caller already excludes requesterUserId=principalUserId):
 *   (visibility='public' AND authorRole IN ('user','admin'))
 *   OR (visibility='merchant_internal' AND authorUserId IS DISTINCT FROM principalUserId)
 * - admin:
 *   authorRole IN ('user','merchant')
 */
export async function countSupportUnreadByTicketIds(
  db: ReadDb,
  principalUserId: number,
  participantRole: ReadStateParticipantRole,
  ticketIds: readonly number[],
): Promise<Map<number, number>> {
  const ids = [...new Set(ticketIds.filter((id) => Number.isSafeInteger(id) && id > 0))]
  const result = new Map<number, number>()
  if (ids.length === 0) return result

  let rows: Array<{ ticketId: number; unreadCount: bigint }>
  if (participantRole === 'buyer') {
    rows = await db.$queryRaw<Array<{ ticketId: number; unreadCount: bigint }>>`
      SELECT m."ticketId" AS "ticketId", COUNT(*)::bigint AS "unreadCount"
      FROM "SupportTicketMessage" m
      LEFT JOIN "ConversationReadState" r
        ON r."principalUserId" = ${principalUserId}
        AND r."participantRole" = 'buyer'
        AND r."conversationType" = 'support'
        AND r."conversationId" = m."ticketId"
      WHERE m."ticketId" = ANY(${ids}::int[])
        AND m."kind" = 'message'
        AND m."visibility" = 'public'
        AND m."authorRole" <> 'system'
        AND m."authorUserId" IS DISTINCT FROM ${principalUserId}
        AND m."id" > COALESCE(r."lastReadMessageId", 0)
      GROUP BY m."ticketId"
    `
  } else if (participantRole === 'merchant') {
    rows = await db.$queryRaw<Array<{ ticketId: number; unreadCount: bigint }>>`
      SELECT m."ticketId" AS "ticketId", COUNT(*)::bigint AS "unreadCount"
      FROM "SupportTicketMessage" m
      LEFT JOIN "ConversationReadState" r
        ON r."principalUserId" = ${principalUserId}
        AND r."participantRole" = 'merchant'
        AND r."conversationType" = 'support'
        AND r."conversationId" = m."ticketId"
      WHERE m."ticketId" = ANY(${ids}::int[])
        AND m."kind" = 'message'
        AND (
          (m."visibility" = 'public' AND m."authorRole" IN ('user', 'admin'))
          OR (m."visibility" = 'merchant_internal' AND m."authorUserId" IS DISTINCT FROM ${principalUserId})
        )
        AND m."id" > COALESCE(r."lastReadMessageId", 0)
      GROUP BY m."ticketId"
    `
  } else {
    rows = await db.$queryRaw<Array<{ ticketId: number; unreadCount: bigint }>>`
      SELECT m."ticketId" AS "ticketId", COUNT(*)::bigint AS "unreadCount"
      FROM "SupportTicketMessage" m
      LEFT JOIN "ConversationReadState" r
        ON r."principalUserId" = ${principalUserId}
        AND r."participantRole" = 'admin'
        AND r."conversationType" = 'support'
        AND r."conversationId" = m."ticketId"
      WHERE m."ticketId" = ANY(${ids}::int[])
        AND m."kind" = 'message'
        AND m."authorRole" IN ('user', 'merchant')
        AND m."id" > COALESCE(r."lastReadMessageId", 0)
      GROUP BY m."ticketId"
    `
  }

  for (const row of rows) {
    result.set(Number(row.ticketId), Number(row.unreadCount))
  }
  return result
}
