/**
 * SPEC-NOTIFY-001 notification inbox service (list / unread / mark read).
 * NTF-09: callers may only access rows where recipientUserId = me.
 */

import type { Prisma } from '@prisma/client'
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

/**
 * D-05：逻辑未过期条件（expiresAt 为空或**严格晚于** now，等于 now 视为
 * 已过期——与归档 cron 的 `lte` 判定同向）。unread-count / 列表各视图 /
 * markAllAsRead / 单条 markAsRead 都按它过滤，正确性不依赖归档 cron 的
 * 及时性；cron（expiryCron.ts）只负责把存储状态最终收敛为 archived。
 */
function notExpired(now: Date): Prisma.NotificationWhereInput {
  return { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }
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
    // payload is optional in list responses; keep for clients that need orderId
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
 * `accountGovernance` / `merchantGovernance` / `adminAuthorization`).
 */
async function isUserBannedLive(userId: number): Promise<boolean> {
  const user = await prisma.user.findUnique({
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
  const historical = await prisma.accountBan.count({ where: { userId } })
  return historical === 0
}

/** Matches merchantCapabilities(status, ownerBanned, ownerRole).includes('history.read'). */
function hasMerchantHistoryRead(status: string | null, ownerBanned: boolean, ownerRole: string | null): boolean {
  if (ownerBanned || ownerRole === 'admin' || !status) return false
  return true
}

async function hasAdminSupportPermissionLive(userId: number): Promise<boolean> {
  const [user, auth, grant] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { role: true } }),
    prisma.adminAuthorization.findUnique({ where: { userId }, select: { tier: true } }),
    prisma.adminPermissionGrant.findFirst({
      where: { userId, revokedAt: null, permissionCode: { in: ['support.read', 'support.handle'] } },
      select: { id: true },
    }),
  ])
  if (!user || user.role !== 'admin' || !auth) return false
  return auth.tier === 'super' || Boolean(grant)
}

/**
 * Resolve current live visibility scope for `category='support'` notifications.
 * Prevents revoked staff, banned owners, or admins who lost support permissions
 * from viewing sensitive support notifications in inbox/archive or receiving
 * SSE frames after revocation (E5). Suspended shops with an unbanned owner keep
 * `history.read`, so existing manual-support notifications remain visible.
 */
const OWNER_ONLY_CS_EVENT_SET = new Set<string>(CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES)

async function resolveSupportNotificationScope(userId: number): Promise<{
  banned: boolean
  allowedMerchantIds: number[]
  ownedMerchantIds: number[]
  canAdminSupport: boolean
}> {
  const banned = await isUserBannedLive(userId)
  if (banned) {
    return { banned: true, allowedMerchantIds: [], ownedMerchantIds: [], canAdminSupport: false }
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
        merchant: {
          select: { id: true, userId: true, status: true, user: { select: { role: true } } },
        },
      },
    }),
  ])

  const candidateMerchants = new Map<number, { id: number; userId: number; status: string; role: string }>()
  if (ownedMerchant) {
    candidateMerchants.set(ownedMerchant.id, {
      id: ownedMerchant.id,
      userId: ownedMerchant.userId,
      status: ownedMerchant.status,
      role: ownedMerchant.user.role,
    })
  }
  for (const row of activeStaffRows) {
    candidateMerchants.set(row.merchant.id, {
      id: row.merchant.id,
      userId: row.merchant.userId,
      status: row.merchant.status,
      role: row.merchant.user.role,
    })
  }

  const allowedMerchantIds: number[] = []
  const ownedMerchantIds: number[] = []
  for (const merchant of candidateMerchants.values()) {
    const ownerBanned = merchant.userId === userId ? false : await isUserBannedLive(merchant.userId)
    if (hasMerchantHistoryRead(merchant.status, ownerBanned, merchant.role)) {
      allowedMerchantIds.push(merchant.id)
      if (merchant.userId === userId) {
        ownedMerchantIds.push(merchant.id)
      }
    }
  }

  const canAdminSupport = user?.role === 'admin'
    ? await hasAdminSupportPermissionLive(userId)
    : false

  return { banned: false, allowedMerchantIds, ownedMerchantIds, canAdminSupport }
}

function buildSupportVisibilityFilter(scope: {
  banned: boolean
  allowedMerchantIds: number[]
  ownedMerchantIds: number[]
  canAdminSupport: boolean
}): Prisma.NotificationWhereInput {
  if (scope.banned) {
    return { category: { not: 'support' } }
  }
  const branches: Prisma.NotificationWhereInput[] = [
    { category: { not: 'support' } },
    { category: 'support', recipientRole: 'user' },
  ]
  if (scope.allowedMerchantIds.length > 0) {
    branches.push({
      category: 'support',
      recipientRole: 'merchant',
      eventType: { notIn: [...CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES] },
      relatedMerchantId: { in: scope.allowedMerchantIds },
    })
  }
  if (scope.ownedMerchantIds.length > 0) {
    branches.push({
      category: 'support',
      recipientRole: 'merchant',
      eventType: { in: [...CS_OWNER_ONLY_NOTIFICATION_EVENT_TYPES] },
      relatedMerchantId: { in: scope.ownedMerchantIds },
    })
  }
  if (scope.canAdminSupport) {
    branches.push({ category: 'support', recipientRole: 'admin' })
  }
  return { OR: branches }
}

async function canReceiveSupportRealtimeNotification(
  recipientUserId: number,
  recipientRole: string,
  relatedMerchantId: number | null,
  eventType: string,
): Promise<boolean> {
  if (await isUserBannedLive(recipientUserId)) return false
  if (recipientRole === 'user') return true
  if (recipientRole === 'merchant') {
    if (relatedMerchantId == null) return false
    const merchant = await prisma.merchant.findUnique({
      where: { id: relatedMerchantId },
      select: { id: true, userId: true, status: true, user: { select: { role: true } } },
    })
    if (!merchant) return false
    // Owner-only CS quota/burn alerts: strictly verify live `Merchant.userId === recipientUserId`
    // (never visible to ordinary staff or after ownership transfer / demotion).
    if (OWNER_ONLY_CS_EVENT_SET.has(eventType)) {
      if (merchant.userId !== recipientUserId) return false
      return hasMerchantHistoryRead(merchant.status, false, merchant.user.role)
    }
    const isMember = merchant.userId === recipientUserId
      || Boolean(await prisma.merchantStaff.findFirst({
        where: { merchantId: merchant.id, userId: recipientUserId, status: 'active' },
        select: { id: true },
      }))
    if (!isMember) return false
    const ownerBanned = merchant.userId === recipientUserId ? false : await isUserBannedLive(merchant.userId)
    return hasMerchantHistoryRead(merchant.status, ownerBanned, merchant.user.role)
  }
  if (recipientRole === 'admin') {
    return hasAdminSupportPermissionLive(recipientUserId)
  }
  return false
}

export async function listNotifications(userId: number, params: ListNotificationsParams = {}) {
  const limit = params.limit ?? 20
  const supportScope = await resolveSupportNotificationScope(userId)
  const filters: Prisma.NotificationWhereInput[] = [
    { recipientUserId: userId },
    buildSupportVisibilityFilter(supportScope),
  ]
  if (params.status) {
    // D-05 复审：unread / read 视图同样立即排除逻辑过期行——只有显式
    // status=archived 历史查询允许跨时间读取归档行。
    filters.push({ status: params.status })
    if (params.status !== 'archived') {
      filters.push(notExpired(new Date()))
    }
  } else {
    // 默认视图排除 archived 与逻辑已过期行（D-05）。
    filters.push({ status: { not: 'archived' } }, notExpired(new Date()))
  }
  if (params.category) filters.push({ category: params.category })
  if (params.cursor != null) {
    filters.push({ id: { lt: params.cursor } })
  }
  const where: Prisma.NotificationWhereInput = { AND: filters }

  const rows = await prisma.notification.findMany({
    where,
    orderBy: { id: 'desc' },
    take: limit + 1,
    select: {
      id: true,
      eventType: true,
      category: true,
      title: true,
      body: true,
      level: true,
      status: true,
      deeplink: true,
      relatedOrderId: true,
      readAt: true,
      createdAt: true,
      payload: true,
    },
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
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
  const supportScope = await resolveSupportNotificationScope(userId)
  const count = await prisma.notification.count({
    // D-05：立即排除逻辑已过期行；E5：同步过滤已失权的 support 通知。
    where: {
      AND: [
        { recipientUserId: userId, status: 'unread' },
        notExpired(new Date()),
        buildSupportVisibilityFilter(supportScope),
      ],
    },
  })
  return { count }
}

export async function markAsRead(userId: number, notificationId: number) {
  const supportScope = await resolveSupportNotificationScope(userId)
  const existing = await prisma.notification.findFirst({
    where: {
      AND: [
        { id: notificationId, recipientUserId: userId },
        buildSupportVisibilityFilter(supportScope),
      ],
    },
    select: {
      id: true,
      status: true,
      readAt: true,
      expiresAt: true,
      eventType: true,
      category: true,
      title: true,
      body: true,
      level: true,
      deeplink: true,
      relatedOrderId: true,
      createdAt: true,
      payload: true,
    },
  })
  if (!existing) throw notFound('通知不存在')

  if (existing.status === 'read' || existing.status === 'archived') {
    return {
      id: existing.id,
      status: existing.status,
      readAt: existing.readAt ? existing.readAt.toISOString() : null,
    }
  }

  const now = new Date()

  // D-05 复审：逻辑已过期的未读行不能被改成 read——原子收敛为 archived
  // （与归档 cron 同一朝向，绝不复活），并按实际状态返回。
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
    // 过期判定进入原子条件：行在本函数运行期间到期时这里落空，走下方
    // 回读路径返回实际状态（不得把已到期行改成 read）。
    where: { id: notificationId, recipientUserId: userId, status: 'unread', ...notExpired(now) },
    data: { status: 'read', readAt: now },
  })

  // Concurrent mark-as-read: treat as already read (idempotent 200).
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

  // PR-5：提示同用户的其他连接刷新未读数（best-effort，失败不影响本操作）。
  await publishReadInvalidation(userId)

  return {
    id: existing.id,
    status: 'read' as const,
    readAt: now.toISOString(),
  }
}

export async function markAllAsRead(userId: number): Promise<{ updated: number }> {
  const now = new Date()
  const supportScope = await resolveSupportNotificationScope(userId)
  const result = await prisma.notification.updateMany({
    // D-05 + P2-02：过期未读行与无权查看的 support/店主专属告警行均不参与批量已读，
    // 防止原店主换主或降级 staff 后篡改已不可见告警或通过 updated 数量推断存在性。
    where: {
      AND: [
        { recipientUserId: userId, status: 'unread' },
        notExpired(now),
        buildSupportVisibilityFilter(supportScope),
      ],
    },
    data: { status: 'read', readAt: now },
  })
  if (result.count > 0) {
    // PR-5：提示同用户的其他连接刷新未读数（best-effort）。
    await publishReadInvalidation(userId)
  }
  return { updated: result.count }
}

/**
 * SPEC-NOTIFY-RT-001 (T-BE-003): safe realtime envelope projection.
 *
 * Explicit column allowlist only — the full Json `payload` (and dedupeKey /
 * recipientUserId) is never returned. deliveryMode / deliveryKind are pulled
 * out as JSON sub-values and re-validated by buildNotificationEnvelope (second
 * sanitization pass). Invalid rows return null (wait for REST convergence).
 */
export async function getRealtimeEnvelope(
  notificationId: number,
  recipientUserId: number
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
  }
  const rows = await prisma.$queryRaw<ProjectionRow[]>`
    SELECT id, "recipientRole", "relatedMerchantId", "eventType", category, title, body, level, deeplink, "relatedOrderId", "createdAt",
           payload->>'deliveryMode' AS "deliveryMode",
           payload->>'deliveryKind' AS "deliveryKind"
    FROM "Notification"
    WHERE id = ${notificationId} AND "recipientUserId" = ${recipientUserId}
    LIMIT 1
  `
  const row = rows[0]
  if (!row) return null

  // E5 + M3b owner-only CS alert live re-authorization & minimal redacted SSE projection.
  if (row.category === 'support') {
    const allowed = await canReceiveSupportRealtimeNotification(
      recipientUserId,
      row.recipientRole,
      row.relatedMerchantId == null ? null : Number(row.relatedMerchantId),
      row.eventType,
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
