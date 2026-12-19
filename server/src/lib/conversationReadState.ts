import type { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'

export type ReadStateParticipantRole = 'buyer' | 'merchant' | 'admin'
export type ReadStateConversationType = 'pre_sales' | 'support'

type ReadDb = Pick<Prisma.TransactionClient, '$queryRaw'> | typeof prisma

/**
 * Atomically advance a participant's read cursor with GREATEST so out-of-order
 * multi-device submissions never roll `lastReadMessageId` backwards (E2).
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
): Promise<{ lastReadMessageId: number; lastReadAt: Date }> {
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
      "lastReadMessageId" = GREATEST("ConversationReadState"."lastReadMessageId", EXCLUDED."lastReadMessageId"),
      "lastReadAt" = CASE
        WHEN EXCLUDED."lastReadMessageId" > "ConversationReadState"."lastReadMessageId"
          THEN EXCLUDED."lastReadAt"
        ELSE "ConversationReadState"."lastReadAt"
      END,
      "updatedAt" = ${now}
    RETURNING "lastReadMessageId", "lastReadAt"
  `
  return rows[0] ?? { lastReadMessageId: clamped, lastReadAt: now }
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
