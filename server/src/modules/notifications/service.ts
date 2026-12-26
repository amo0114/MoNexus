/**
 * SPEC-NOTIFY-001 notification inbox service (list / unread / mark read / realtime envelope).
 * NTF-09: callers may only access rows where recipientUserId = me.
 *
 * Multi-CS P1 (P1-02 / R2-P1-01):
 * - Classifies `category='support'` notifications by explicit business direction
 *   (`REQUESTER_SUPPORT_NOTIFICATION_EVENTS`, `OWNER_ONLY_CS_NOTIFICATION_EVENTS`,
 *   `MERCHANT_AFTER_SALES_NOTIFICATION_EVENTS`, `MERCHANT_PRE_SALES_NOTIFICATION_EVENTS`).
 * - Preserves merchant-initiated platform ticket notifications (`support.replied_requester`,
 *   `support.resolved_requester`) as requester notifications.
 * - Filters merchant CS workbench notifications live against `SupportTicket`/`PreSalesConversation`,
 *   `MerchantCsConfig.staffSharedReadEnabled`, and `MerchantStaff.id` dual tenure anchors
 *   (`assigneeStaffId` / `lastHandledStaffId`) across list, archive, unread-count, markAsRead,
 *   markAllAsRead, and SSE `getRealtimeEnvelope`, without importing `support` or `preSales` (AG-05).
 */

import { Prisma } from '@prisma/client'
import {
  buildPreSalesLogicallyClosedSql,
  classifySupportNotificationDirection,
  evaluateAfterSalesAccess,
  evaluatePreSalesAccess,
  isPreSalesPeriodGroupLogicallyClosed,
  MERCHANT_AFTER_SALES_NOTIFICATION_EVENTS,
  MERCHANT_PRE_SALES_NOTIFICATION_EVENTS,
  REQUESTER_SUPPORT_NOTIFICATION_EVENTS,
} from '../../lib/csAccessPolicy.js'
import { readDbClockTimestamp } from '../../lib/csLocks.js'
import { prisma } from '../../lib/prisma.js'
import { notFound } from '../../lib/httpError.js'
import { buildNotificationEnvelope, type NotificationEnvelope } from './realtime/protocol.js'
import { publishReadInvalidation } from './dispatcher.js'
import { CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from './templates.js'

export type ListNotificationsParams = {
  cursor?: number
  limit?: number
  status?: 'unread' | 'read' | 'archived'
  category?: string
}

/** 行级判断：该通知是否仍在逻辑有效期内。 */
function isNotExpired(row: { expiresAt: Date | null }, now: Date): boolean {
  return row.expiresAt === null || row.expiresAt.getTime() > now.getTime()
}

function serializeNotification(row: {
  id: number
  eventType: string
  category: string
  title: string
  body: string
  level: string
  status: string
  deeplink: string
  relatedOrderId: number | null
  readAt: Date | null
  createdAt: Date
  payload: Prisma.JsonValue | null
}) {
  return {
    id: row.id,
    eventType: row.eventType,
    category: row.category,
    title: row.title,
    body: row.body,
    level: row.level,
    status: row.status,
    deeplink: row.deeplink,
    relatedOrderId: row.relatedOrderId,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    payload: row.payload ?? null,
  }
}

/**
 * Thumbnails are joined at read time from the order (never stored in the
 * notification row, NTF-12): the recipient already sees this image on the order.
 * Same precedence as the order serializer — the purchase-time snapshot wins.
 */
async function productImagesByOrder(rows: Array<{ relatedOrderId: number | null }>): Promise<Map<number, string>> {
  const orderIds = [...new Set(rows.flatMap(row => (row.relatedOrderId == null ? [] : [row.relatedOrderId])))]
  if (orderIds.length === 0) return new Map()
  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds } },
    select: { id: true, productImageUrlSnapshot: true, product: { select: { imageUrl: true } } },
  })
  const images = new Map<number, string>()
  for (const order of orders) {
    const url = order.productImageUrlSnapshot ?? order.product.imageUrl
    if (url) images.set(order.id, url)
  }
  return images
}

/**
 * Local DB-only mirrors of account ban, merchant history.read capability, and
 * admin support permission checks so `notifications` stays strictly acyclic
 * under AG-05 (`orders → notifications`, so `notifications` must not import
 * `accountGovernance` / `merchantGovernance` / `adminAuthorization` / `support`).
 */
async function isUserBannedLive(
  userId: number,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<boolean> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      status: true,
      accountBans: { where: { releasedAt: null }, select: { expiresAt: true } },
    },
  })
  if (!user) return true
  if (user.accountBans.some((b) => b.expiresAt === null || b.expiresAt.getTime() > Date.now())) {
    return true
  }
  if (user.status === 'active' || user.status === '正常') return false
  if (!['banned', '已封禁'].includes(user.status)) return true
  if (user.accountBans.length > 0) return false
  const historical = await db.accountBan.count({ where: { userId } })
  return historical === 0
}

/** Matches merchantCapabilities(status, ownerBanned, ownerRole).includes('history.read'). */
function hasMerchantHistoryRead(status: string | null, ownerBanned: boolean, ownerRole: string | null): boolean {
  if (ownerBanned || ownerRole === 'admin' || !status) return false
  return true
}

async function hasAdminSupportPermissionLive(
  userId: number,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<boolean> {
  const [user, auth, grant] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { role: true } }),
    db.adminAuthorization.findUnique({ where: { userId }, select: { tier: true } }),
    db.adminPermissionGrant.findFirst({
      where: { userId, revokedAt: null, permissionCode: { in: ['support.read', 'support.handle'] } },
      select: { id: true },
    }),
  ])
  if (!user || user.role !== 'admin' || !auth) return false
  return auth.tier === 'super' || Boolean(grant)
}

const OWNER_ONLY_CS_EVENT_SET = new Set<string>(CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES)

type SupportNotificationScope = {
  banned: boolean
  ownedMerchantIds: number[]
  staffMemberships: Array<{ merchantId: number; staffId: number }>
  canAdminSupport: boolean
}

async function resolveSupportNotificationScope(userId: number): Promise<SupportNotificationScope> {
  const banned = await isUserBannedLive(userId)
  if (banned) {
    return { banned: true, ownedMerchantIds: [], staffMemberships: [], canAdminSupport: false }
  }

  const [user, ownedMerchant, activeStaffRows] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { role: true } }),
    prisma.merchant.findUnique({
      where: { userId },
      select: { id: true, userId: true, status: true, user: { select: { role: true } } },
    }),
    prisma.merchantStaff.findMany({
      where: { userId, status: 'active' },
      select: {
        id: true,
        merchant: {
          select: { id: true, userId: true, status: true, user: { select: { role: true } } },
        },
      },
    }),
  ])

  const ownedMerchantIds: number[] = []
  if (ownedMerchant && hasMerchantHistoryRead(ownedMerchant.status, false, ownedMerchant.user.role)) {
    ownedMerchantIds.push(ownedMerchant.id)
  }

  const staffMemberships: Array<{ merchantId: number; staffId: number }> = []
  for (const row of activeStaffRows) {
    if (row.merchant.userId === userId) continue
    const ownerBanned = await isUserBannedLive(row.merchant.userId)
    if (hasMerchantHistoryRead(row.merchant.status, ownerBanned, row.merchant.user.role)) {
      staffMemberships.push({ merchantId: row.merchant.id, staffId: row.id })
    }
  }

  const canAdminSupport = user?.role === 'admin'
    ? await hasAdminSupportPermissionLive(userId)
    : false

  return { banned: false, ownedMerchantIds, staffMemberships, canAdminSupport }
}

/**
 * Builds parameterized SQL visibility filter matching `csAccessPolicy.ts` live rules across
 * list, archive, unread-count, markAsRead, and markAllAsRead (single-query, exact pagination).
 */
function buildSupportVisibilitySql(userId: number, scope: SupportNotificationScope, dbNow: Date): Prisma.Sql {
  if (scope.banned) {
    return Prisma.sql`n."category" <> 'support'`
  }

  const requesterEvents = [...REQUESTER_SUPPORT_NOTIFICATION_EVENTS]
  const afterSalesEvents = [...MERCHANT_AFTER_SALES_NOTIFICATION_EVENTS]
  const preSalesEvents = [...MERCHANT_PRE_SALES_NOTIFICATION_EVENTS]
  const preSalesLogicallyClosedSql = buildPreSalesLogicallyClosedSql(dbNow)

  const branches: Prisma.Sql[] = [
    Prisma.sql`n."category" <> 'support'`,
    // Requester-side notifications (including merchant-initiated platform tickets!)
    Prisma.sql`(n."category" = 'support' AND (n."recipientRole" = 'user' OR n."eventType" = ANY(${requesterEvents}::text[])))`,
  ]

  if (scope.canAdminSupport) {
    branches.push(Prisma.sql`(n."category" = 'support' AND n."recipientRole" = 'admin')`)
  }

  if (scope.ownedMerchantIds.length > 0) {
    // Live owner with history.read sees all shop merchant notifications (CS workbench, owner-only alerts, legacy notices)
    branches.push(
      Prisma.sql`(n."category" = 'support' AND n."recipientRole" = 'merchant' AND n."relatedMerchantId" = ANY(${scope.ownedMerchantIds}::int4[]))`,
    )
  }

  for (const membership of scope.staffMemberships) {
    // Active staff: after-sales workbench notifications live-checked against MerchantStaff + SupportTicket + MerchantCsConfig + staffId tenure
    branches.push(Prisma.sql`(
      n."category" = 'support'
      AND n."recipientRole" = 'merchant'
      AND n."relatedMerchantId" = ${membership.merchantId}
      AND n."eventType" = ANY(${afterSalesEvents}::text[])
      AND EXISTS (
        SELECT 1
        FROM "MerchantStaff" ms
        WHERE ms."id" = ${membership.staffId}
          AND ms."merchantId" = ${membership.merchantId}
          AND ms."userId" = ${userId}
          AND ms."status" = 'active'
      )
      AND EXISTS (
        SELECT 1
        FROM "SupportTicket" t
        LEFT JOIN "MerchantCsConfig" cfg ON cfg."merchantId" = t."merchantId"
        WHERE t."channel" = 'merchant'
          AND t."merchantId" = ${membership.merchantId}
          AND t."ticketNo" = n."payload"->>'ticketNo'
          AND t."requesterUserId" <> ${userId}
          AND (
            COALESCE(cfg."staffSharedReadEnabled", false) = true
            OR (t."receptionStatus" = 'human_active' AND t."claimedByUserId" = ${userId})
            OR (t."assigneeUserId" = ${userId} AND t."assigneeStaffId" = ${membership.staffId})
            OR (t."status" IN ('resolved', 'closed') AND t."lastHandledByUserId" = ${userId} AND t."lastHandledStaffId" = ${membership.staffId})
            OR (t."status" IN ('open', 'waiting_requester') AND (t."receptionStatus" <> 'human_active' OR t."claimedByUserId" IS NULL))
          )
      )
    )`)

    // Active staff: pre-sales workbench notifications live-checked against MerchantStaff + PreSalesConversation + logical expiry + MerchantCsConfig + staffId tenure
    branches.push(Prisma.sql`(
      n."category" = 'support'
      AND n."recipientRole" = 'merchant'
      AND n."relatedMerchantId" = ${membership.merchantId}
      AND n."eventType" = ANY(${preSalesEvents}::text[])
      AND EXISTS (
        SELECT 1
        FROM "MerchantStaff" ms
        WHERE ms."id" = ${membership.staffId}
          AND ms."merchantId" = ${membership.merchantId}
          AND ms."userId" = ${userId}
          AND ms."status" = 'active'
      )
      AND EXISTS (
        SELECT 1
        FROM "PreSalesConversation" c
        LEFT JOIN "MerchantCsConfig" cfg ON cfg."merchantId" = c."merchantId"
        WHERE c."merchantId" = ${membership.merchantId}
          AND c."conversationNo" = n."payload"->>'conversationNo'
          AND c."buyerUserId" <> ${userId}
          AND (
            COALESCE(cfg."staffSharedReadEnabled", false) = true
            OR (c."receptionStatus" = 'human_active' AND c."claimedByUserId" = ${userId})
            OR (${preSalesLogicallyClosedSql} AND c."lastHandledByUserId" = ${userId} AND c."lastHandledStaffId" = ${membership.staffId})
            OR (c."status" IN ('open', 'grace') AND NOT ${preSalesLogicallyClosedSql} AND (c."receptionStatus" <> 'human_active' OR c."claimedByUserId" IS NULL))
          )
      )
    )`)
  }

  return Prisma.sql`(${Prisma.join(branches, ' OR ')})`
}

async function canReceiveSupportRealtimeNotification(
  recipientUserId: number,
  recipientRole: string,
  relatedMerchantId: number | null,
  eventType: string,
  ticketNo: string | null,
  conversationNo: string | null,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    if (await isUserBannedLive(recipientUserId, tx)) return false

    const direction = classifySupportNotificationDirection(eventType, recipientRole)
    if (direction === 'requester') return true
    if (direction === 'admin') return hasAdminSupportPermissionLive(recipientUserId, tx)

    if (relatedMerchantId == null) return false
    const merchant = await tx.merchant.findUnique({
      where: { id: relatedMerchantId },
      select: { id: true, userId: true, status: true, user: { select: { role: true } } },
    })
    if (!merchant) return false

    const isOwner = merchant.userId === recipientUserId
    if (direction === 'owner_only_cs' || direction === 'unknown_merchant') {
      if (!isOwner) return false
      return hasMerchantHistoryRead(merchant.status, false, merchant.user.role)
    }

    const ownerBanned = isOwner ? false : await isUserBannedLive(merchant.userId, tx)
    if (!hasMerchantHistoryRead(merchant.status, ownerBanned, merchant.user.role)) return false
    if (isOwner) return true

    // Active staff live check using exact `csAccessPolicy.ts` evaluator in a single RepeatableRead snapshot.
    const activeStaff = await tx.merchantStaff.findFirst({
      where: { merchantId: merchant.id, userId: recipientUserId, status: 'active' },
      select: { id: true },
    })
    if (!activeStaff) return false

    const actor = {
      userId: recipientUserId,
      merchantId: merchant.id,
      memberRole: 'staff' as const,
      staffId: activeStaff.id,
      canRead: true,
      canWrite: false,
    }
    const configRow = await tx.merchantCsConfig.findUnique({
      where: { merchantId: merchant.id },
      select: { staffSharedReadEnabled: true },
    })
    const sharedReadEnabled = configRow?.staffSharedReadEnabled ?? false

    if (direction === 'merchant_after_sales') {
      if (!ticketNo) return false
      const ticket = await tx.supportTicket.findUnique({
        where: { ticketNo },
        select: {
          channel: true,
          merchantId: true,
          requesterUserId: true,
          status: true,
          escalatedAt: true,
          assigneeUserId: true,
          assigneeStaffId: true,
          assignmentEpoch: true,
          receptionStatus: true,
          claimedByUserId: true,
          lastHandledByUserId: true,
          lastHandledStaffId: true,
          claimEpoch: true,
        },
      })
      if (!ticket) return false
      return evaluateAfterSalesAccess(actor, ticket, { sharedReadEnabled }).canDiscover
    }

    if (direction === 'merchant_pre_sales') {
      if (!conversationNo) return false
      const [conv, dbNow] = await Promise.all([
        tx.preSalesConversation.findUnique({
          where: { conversationNo },
          select: {
            merchantId: true,
            buyerUserId: true,
            status: true,
            receptionStatus: true,
            claimedByUserId: true,
            lastHandledByUserId: true,
            lastHandledStaffId: true,
            claimEpoch: true,
            periodGroup: {
              select: {
                status: true,
                serviceEndedAt: true,
                graceCloseAt: true,
                entitlements: {
                  select: {
                    planType: true,
                    status: true,
                    startsAt: true,
                    endsAt: true,
                    endedAt: true,
                    remainingReplies: true,
                  },
                },
              },
            },
          },
        }),
        readDbClockTimestamp(tx),
      ])
      if (!conv) return false
      const logicalClosed = conv.status === 'closed' || isPreSalesPeriodGroupLogicallyClosed(
        conv.periodGroup,
        conv.periodGroup?.entitlements ?? [],
        dbNow,
      )
      return evaluatePreSalesAccess(actor, conv, { sharedReadEnabled, logicalClosed }).canDiscover
    }

    return false
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
}

type NotificationQueryRow = {
  id: number
  eventType: string
  category: string
  title: string
  body: string
  level: string
  status: string
  deeplink: string
  relatedOrderId: number | null
  readAt: Date | null
  createdAt: Date
  payload: Prisma.JsonValue | null
}

export async function listNotifications(userId: number, params: ListNotificationsParams = {}) {
  const limit = params.limit ?? 20
  const [now, supportScope] = await Promise.all([
    readDbClockTimestamp(prisma),
    resolveSupportNotificationScope(userId),
  ])

  const conditions: Prisma.Sql[] = [
    Prisma.sql`n."recipientUserId" = ${userId}`,
    buildSupportVisibilitySql(userId, supportScope, now),
  ]

  if (params.status) {
    conditions.push(Prisma.sql`n."status" = ${params.status}`)
    if (params.status !== 'archived') {
      conditions.push(Prisma.sql`(n."expiresAt" IS NULL OR n."expiresAt" > ${now})`)
    }
  } else {
    conditions.push(Prisma.sql`n."status" <> 'archived'`)
    conditions.push(Prisma.sql`(n."expiresAt" IS NULL OR n."expiresAt" > ${now})`)
  }
  if (params.category) {
    conditions.push(Prisma.sql`n."category" = ${params.category}`)
  }
  if (params.cursor != null) {
    conditions.push(Prisma.sql`n."id" < ${params.cursor}`)
  }

  const rows = await prisma.$queryRaw<NotificationQueryRow[]>`
    SELECT n."id", n."eventType", n."category", n."title", n."body", n."level", n."status",
           n."deeplink", n."relatedOrderId", n."readAt", n."createdAt", n."payload"
    FROM "Notification" n
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY n."id" DESC
    LIMIT ${limit + 1}
  `

  const normalized = rows.map((row) => ({
    ...row,
    id: Number(row.id),
    relatedOrderId: row.relatedOrderId == null ? null : Number(row.relatedOrderId),
  }))

  const hasMore = normalized.length > limit
  const page = hasMore ? normalized.slice(0, limit) : normalized
  const nextCursor = hasMore ? page[page.length - 1]!.id : null
  const images = await productImagesByOrder(page)

  return {
    notifications: page.map(row => ({
      ...serializeNotification(row),
      productImageUrl: row.relatedOrderId == null ? null : images.get(row.relatedOrderId) ?? null,
    })),
    nextCursor,
    hasMore,
  }
}

export async function getUnreadCount(userId: number): Promise<{ count: number }> {
  const [now, supportScope] = await Promise.all([
    readDbClockTimestamp(prisma),
    resolveSupportNotificationScope(userId),
  ])
  const visibilitySql = buildSupportVisibilitySql(userId, supportScope, now)
  const rows = await prisma.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*)::bigint AS "count"
    FROM "Notification" n
    WHERE n."recipientUserId" = ${userId}
      AND n."status" = 'unread'
      AND (n."expiresAt" IS NULL OR n."expiresAt" > ${now})
      AND ${visibilitySql}
  `
  return { count: Number(rows[0]?.count ?? 0) }
}

export async function markAsRead(userId: number, notificationId: number) {
  const [dbNow, supportScope] = await Promise.all([
    readDbClockTimestamp(prisma),
    resolveSupportNotificationScope(userId),
  ])
  const visibilitySql = buildSupportVisibilitySql(userId, supportScope, dbNow)
  const found = await prisma.$queryRaw<
    Array<{
      id: number
      status: string
      readAt: Date | null
      expiresAt: Date | null
    }>
  >`
    SELECT n."id", n."status", n."readAt", n."expiresAt"
    FROM "Notification" n
    WHERE n."id" = ${notificationId}
      AND n."recipientUserId" = ${userId}
      AND ${visibilitySql}
    LIMIT 1
  `
  const existing = found[0]
  if (!existing) throw notFound('通知不存在')

  if (existing.status === 'read' || existing.status === 'archived') {
    return {
      id: Number(existing.id),
      status: existing.status,
      readAt: existing.readAt ? existing.readAt.toISOString() : null,
    }
  }

  const now = new Date()

  // D-05: logically expired unread row converges atomically to archived rather than read.
  if (!isNotExpired(existing, now)) {
    await prisma.notification.updateMany({
      where: { id: notificationId, recipientUserId: userId, status: 'unread', expiresAt: { lte: now } },
      data: { status: 'archived' },
    })
    const converged = await prisma.notification.findFirst({
      where: { id: notificationId, recipientUserId: userId },
      select: { id: true, status: true, readAt: true },
    })
    if (!converged) throw notFound('通知不存在')
    return {
      id: converged.id,
      status: converged.status,
      readAt: converged.readAt ? converged.readAt.toISOString() : null,
    }
  }

  const updated = await prisma.notification.updateMany({
    where: {
      id: notificationId,
      recipientUserId: userId,
      status: 'unread',
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    data: { status: 'read', readAt: now },
  })

  if (updated.count === 0) {
    const again = await prisma.notification.findFirst({
      where: { id: notificationId, recipientUserId: userId },
      select: { id: true, status: true, readAt: true },
    })
    if (!again) throw notFound('通知不存在')
    return {
      id: again.id,
      status: again.status,
      readAt: again.readAt ? again.readAt.toISOString() : null,
    }
  }

  await publishReadInvalidation(userId)

  return {
    id: Number(existing.id),
    status: 'read' as const,
    readAt: now.toISOString(),
  }
}

export async function markAllAsRead(userId: number): Promise<{ updated: number }> {
  const [now, supportScope] = await Promise.all([
    readDbClockTimestamp(prisma),
    resolveSupportNotificationScope(userId),
  ])
  const visibilitySql = buildSupportVisibilitySql(userId, supportScope, now)
  const updatedCount = await prisma.$executeRaw`
    UPDATE "Notification" n
    SET "status" = 'read', "readAt" = ${now}
    WHERE n."recipientUserId" = ${userId}
      AND n."status" = 'unread'
      AND (n."expiresAt" IS NULL OR n."expiresAt" > ${now})
      AND ${visibilitySql}
  `
  if (updatedCount > 0) {
    await publishReadInvalidation(userId)
  }
  return { updated: Number(updatedCount) }
}

/**
 * SPEC-NOTIFY-RT-001 (T-BE-003): safe realtime envelope projection with live conversation-level auth.
 */
export async function getRealtimeEnvelope(
  notificationId: number,
  recipientUserId: number,
): Promise<NotificationEnvelope | null> {
  type ProjectionRow = {
    id: number
    recipientRole: string
    relatedMerchantId: number | null
    eventType: string
    category: string
    title: string
    body: string
    level: string
    deeplink: string
    relatedOrderId: number | null
    createdAt: Date
    deliveryMode: string | null
    deliveryKind: string | null
    ticketNo: string | null
    conversationNo: string | null
  }
  const rows = await prisma.$queryRaw<ProjectionRow[]>`
    SELECT id, "recipientRole", "relatedMerchantId", "eventType", category, title, body, level, deeplink, "relatedOrderId", "createdAt",
           payload->>'deliveryMode' AS "deliveryMode",
           payload->>'deliveryKind' AS "deliveryKind",
           payload->>'ticketNo' AS "ticketNo",
           payload->>'conversationNo' AS "conversationNo"
    FROM "Notification"
    WHERE id = ${notificationId} AND "recipientUserId" = ${recipientUserId}
    LIMIT 1
  `
  const row = rows[0]
  if (!row) return null

  if (row.category === 'support') {
    const allowed = await canReceiveSupportRealtimeNotification(
      recipientUserId,
      row.recipientRole,
      row.relatedMerchantId == null ? null : Number(row.relatedMerchantId),
      row.eventType,
      row.ticketNo,
      row.conversationNo,
    )
    if (!allowed) return null

    if (OWNER_ONLY_CS_EVENT_SET.has(row.eventType)) {
      return buildNotificationEnvelope({
        id: Number(row.id),
        eventType: row.eventType,
        category: row.category,
        title: '付费客服额度与状态提醒',
        body: '店铺付费客服额度或保护状态有更新，请前往商家后台查看。',
        level: row.level,
        deeplink: '/merchant/customer-service',
        relatedOrderId: null,
        createdAt: row.createdAt,
      })
    }

    const genericDeeplink = row.recipientRole === 'admin'
      ? '/admin?tab=support'
      : row.recipientRole === 'merchant'
        && !row.eventType.endsWith('_requester')
        && !row.eventType.endsWith('_buyer')
        ? '/merchant-support'
        : '/support'

    return buildNotificationEnvelope({
      id: Number(row.id),
      eventType: row.eventType,
      category: row.category,
      title: '客服消息更新',
      body: '你有一条新的客服消息或状态更新，请打开客服页面查看。',
      level: row.level,
      deeplink: genericDeeplink,
      relatedOrderId: null,
      createdAt: row.createdAt,
    })
  }

  return buildNotificationEnvelope({
    id: Number(row.id),
    eventType: row.eventType,
    category: row.category,
    title: row.title,
    body: row.body,
    level: row.level,
    deeplink: row.deeplink,
    relatedOrderId: row.relatedOrderId == null ? null : Number(row.relatedOrderId),
    createdAt: row.createdAt,
    deliveryMode: row.deliveryMode ?? undefined,
    deliveryKind: row.deliveryKind ?? undefined,
  })
}
