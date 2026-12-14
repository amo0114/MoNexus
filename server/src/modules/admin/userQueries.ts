import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { resolvePagination } from '../../lib/pagination.js'
import { badRequest, notFound } from '../../lib/httpError.js'
import { normalizeStoredIpHint } from '../../lib/clientIp.js'
import { isKnownDeviceLabel, normalizeStoredDeviceLabel, sessionDeviceLabel } from '../../lib/deviceHint.js'
import { adminNetworkAccessTotal } from '../../lib/metrics.js'
import { accountStatus, effectiveBanWhere, legacyStatus } from '../accountGovernance/status.js'
import { assertPermission, authorization } from '../adminAuthorization/service.js'
import { legacyAdminSessionStartCutoff } from '../auth/sessionPolicy.js'
import {
  MFA_LOGIN_FAILURE_REASONS,
  MFA_VERIFICATION_METHODS,
  SESSION_REVOCATION_REASONS,
} from '../auth/securityEvents.js'
import {
  readSecurityEventNetworkSnapshot,
  readSessionNetworkSnapshots,
} from '../auth/networkSnapshot.js'
import { accountSources } from '../wallet/index.js'
import { cursorPage, decodeCursor, writeGovernanceAudit } from '../governance/common.js'
import { serializeBan } from '../accountGovernance/service.js'

const SESSION_REVOCATION_REASON_SET = new Set<string>(SESSION_REVOCATION_REASONS)
const MFA_VERIFICATION_METHOD_SET = new Set<string>(MFA_VERIFICATION_METHODS)
const MFA_LOGIN_FAILURE_REASON_SET = new Set<string>(MFA_LOGIN_FAILURE_REASONS)
const MAX_SAFE_SECURITY_EVENT_COUNT = 100_000

function sanitizeSessionRevokeReason(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  if (value === 'refresh_rotation') return null
  return SESSION_REVOCATION_REASON_SET.has(value) ? value : null
}

type SessionFamilySqlRow = {
  id: string
  createdAt: Date
  lastUsedAt: Date
  expiresAt: Date
  absoluteExpiresAt: Date | null
  revokedAt: Date | null
  revokeReason: string | null
  familyTerminalReason: string | null
  deviceLabel: string | null
  ipHint: string | null
  ip: string | null
  userAgent: string | null
  revoked: boolean
  status: 'active' | 'expired' | 'revoked'
}

function parseSafeSecurityEventCount(value: unknown): number | null {
  if (
    typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= MAX_SAFE_SECURITY_EVENT_COUNT
  ) {
    return value
  }
  return null
}

function projectAdminSecurityEvent(row: {
  id: number
  type: string
  sessionId: string | null
  deviceHint: string | null
  detailSafe: unknown
  createdAt: Date
}) {
  const safeDeviceHint = isKnownDeviceLabel(row.deviceHint) ? row.deviceHint : null
  const detail =
    row.detailSafe && typeof row.detailSafe === 'object' && !Array.isArray(row.detailSafe)
      ? (row.detailSafe as Record<string, unknown>)
      : null

  let reason: string | null = null
  let action: string | null = null
  let revokedCount: number | null = null
  let method: 'totp' | 'recovery_code' | null = null

  if (detail) {
    switch (row.type) {
      case 'session_revoked': {
        if (typeof detail.reason === 'string' && SESSION_REVOCATION_REASON_SET.has(detail.reason)) {
          reason = detail.reason
        }
        revokedCount = parseSafeSecurityEventCount(detail.revokedCount)
        break
      }
      case 'session_replay_detected': {
        if (detail.action === 'revoke_all_user_sessions') {
          action = 'revoke_all_user_sessions'
        }
        revokedCount = parseSafeSecurityEventCount(detail.revokedCount)
        break
      }
      case 'mfa_login_succeeded': {
        if (typeof detail.method === 'string' && MFA_VERIFICATION_METHOD_SET.has(detail.method)) {
          method = detail.method as 'totp' | 'recovery_code'
        }
        break
      }
      case 'mfa_login_failed': {
        if (typeof detail.method === 'string' && MFA_VERIFICATION_METHOD_SET.has(detail.method)) {
          method = detail.method as 'totp' | 'recovery_code'
        }
        if (typeof detail.reason === 'string' && MFA_LOGIN_FAILURE_REASON_SET.has(detail.reason)) {
          reason = detail.reason
        }
        break
      }
      case 'mfa_enrolled': {
        if (detail.method === 'totp') {
          method = 'totp'
        }
        break
      }
      case 'mfa_break_glass_reset': {
        revokedCount = parseSafeSecurityEventCount(detail.revokedCount)
        break
      }
      default:
        break
    }
  }

  return {
    id: row.id,
    type: row.type,
    sessionId: row.sessionId ?? null,
    deviceHint: safeDeviceHint,
    createdAt: row.createdAt,
    reason,
    action,
    revokedCount,
    method,
  }
}

export type UserListQuery = {
  page?: number
  pageSize?: number
  q?: string
  accountStatus?: 'active' | 'banned'
  role?: string
  merchantStatus?: string
  emailVerified?: boolean
  registeredFrom?: string
  registeredTo?: string
  lastLoginFrom?: string
  lastLoginTo?: string
  sort?: 'createdAt' | 'lastLoginAt' | 'orderCount' | 'netSpentPoints'
  direction?: 'asc' | 'desc'
}
export function orderStatsQuery(restriction = Prisma.empty) {
  return Prisma.sql`
  SELECT o."userId", COUNT(*)::int AS "orderCount",
    COALESCE(SUM(w.charged),0)::bigint AS "chargedPoints", COALESCE(SUM(w.refunded),0)::bigint AS "refundedPoints",
    COUNT(*) FILTER (WHERE o.status IN ('delivered','completed','closed','disputed','refunded') AND COALESCE(w.charged,0)=0)::int AS "unprovenCount"
  FROM "Order" o
  LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount) FILTER (WHERE kind IN ('spend','capture')),0)::bigint charged,
    COALESCE(SUM(amount) FILTER (WHERE kind IN ('refund','legacy_refund')),0)::bigint refunded
    FROM "WalletOperation" wo WHERE wo."sourceKind"='order' AND wo."sourceId"=o.id::text AND wo."userId"=o."userId") w ON TRUE
  ${restriction}
  GROUP BY o."userId"`
}
export function statsDto(row: {
  orderCount?: number
  chargedPoints?: bigint | number
  refundedPoints?: bigint | number
  unprovenCount?: number
}) {
  const chargedPoints = Number(row.chargedPoints ?? 0),
    refundedPoints = Number(row.refundedPoints ?? 0)
  if (!Number.isSafeInteger(chargedPoints) || !Number.isSafeInteger(refundedPoints))
    throw new Error('governance_stats_out_of_safe_range')
  return {
    orderCount: row.orderCount ?? 0,
    chargedPoints,
    refundedPoints,
    netSpentPoints: chargedPoints - refundedPoints,
    legacyCompleteness: row.unprovenCount ? (chargedPoints ? 'partial' : 'unknown') : 'complete',
  }
}
export async function listGovernanceUsers(actor: number, q: UserListQuery) {
  await assertPermission(actor, 'users.read')
  const { page, pageSize } = await resolvePagination(q.page, q.pageSize)
  const clauses: Prisma.Sql[] = [Prisma.sql`TRUE`]
  if (q.accountStatus)
    clauses.push(Prisma.sql`governance_user_active(u.id) = ${q.accountStatus === 'active'}`)
  if (q.role) clauses.push(Prisma.sql`u.role=${q.role}`)
  if (q.merchantStatus) clauses.push(Prisma.sql`m.status=${q.merchantStatus}`)
  if (q.emailVerified !== undefined)
    clauses.push(
      q.emailVerified
        ? Prisma.sql`u."emailVerified" IS NOT NULL`
        : Prisma.sql`u."emailVerified" IS NULL`,
    )
  for (const [key, col, lower] of [
    ['registeredFrom', 'createdAt', true],
    ['registeredTo', 'createdAt', false],
    ['lastLoginFrom', 'lastLoginAt', true],
    ['lastLoginTo', 'lastLoginAt', false],
  ] as const) {
    if (q[key])
      clauses.push(
        lower
          ? Prisma.sql`${Prisma.raw(`u."${col}"`)} >= ${new Date(q[key]!)}`
          : Prisma.sql`${Prisma.raw(`u."${col}"`)} < ${new Date(q[key]!)}`,
      )
  }
  if (q.q) {
    const text = q.q.trim()
    if (/^\d+$/.test(text) && Number.isSafeInteger(Number(text)))
      clauses.push(Prisma.sql`u.id=${Number(text)}`)
    else if (text.includes('@')) clauses.push(Prisma.sql`u.email=${text.toLowerCase()}`)
    else {
      const term = `%${text.replace(/[\\%_]/g, '\\$&')}%`
      clauses.push(
        Prisma.sql`(u.email ILIKE ${term} OR u.nickname ILIKE ${term} OR m.name ILIKE ${term})`,
      )
    }
  }
  const where = Prisma.join(clauses, ' AND ')
  const sort = {
    createdAt: 'u."createdAt"',
    lastLoginAt: 'u."lastLoginAt"',
    orderCount: 'COALESCE(s."orderCount",0)',
    netSpentPoints: '(COALESCE(s."chargedPoints",0)-COALESCE(s."refundedPoints",0))',
  }[q.sort ?? 'createdAt']
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '5000ms'`
      const total = await tx.$queryRaw<
        Array<{ total: bigint }>
      >`SELECT COUNT(*) total FROM "User" u LEFT JOIN "Merchant" m ON m."userId"=u.id WHERE ${where}`
      const rows = await tx.$queryRaw<
        Array<{
          id: number
          email: string
          nickname: string | null
          role: string
          emailVerified: Date | null
          createdAt: Date
          lastLoginAt: Date | null
          merchantStatus: string | null
          isActive: boolean
          balance: number | null
          orderCount: number
          chargedPoints: bigint
          refundedPoints: bigint
          unprovenCount: number
        }>
      >`
      WITH selected AS MATERIALIZED (
        SELECT u.id,u.email,u.nickname,u.role,u."emailVerified",u."createdAt",u."lastLoginAt",m.status "merchantStatus",pa.balance
        FROM "User" u LEFT JOIN "Merchant" m ON m."userId"=u.id LEFT JOIN "PointAccount" pa ON pa."userId"=u.id
        WHERE ${where}
        ${['orderCount', 'netSpentPoints'].includes(q.sort ?? '') ? Prisma.empty : Prisma.sql`ORDER BY ${Prisma.raw(sort)} ${Prisma.raw(q.direction === 'asc' ? 'ASC' : 'DESC')} NULLS LAST,u.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`}
      ), stats AS (${orderStatsQuery(Prisma.sql`WHERE o."userId" IN (SELECT id FROM selected)`)})
      SELECT u.*,governance_user_active(u.id) "isActive",s."orderCount",s."chargedPoints",s."refundedPoints",s."unprovenCount"
      FROM selected u LEFT JOIN stats s ON s."userId"=u.id
      ORDER BY ${Prisma.raw(sort)} ${Prisma.raw(q.direction === 'asc' ? 'ASC' : 'DESC')} NULLS LAST, u.id DESC
      ${['orderCount', 'netSpentPoints'].includes(q.sort ?? '') ? Prisma.sql`LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}` : Prisma.empty}`
      return {
        items: rows.map(({ isActive, balance, unprovenCount, ...u }) => ({
          ...u,
          ...statsDto({ ...u, unprovenCount }),
          accountStatus: isActive ? 'active' : 'banned',
          status: isActive ? '正常' : '已封禁',
          pointAccount: balance === null ? null : { balance },
        })),
        total: Number(total[0].total),
        page,
        pageSize,
      }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )
}
export async function userDetail(actor: number, userId: number) {
  const auth = await assertPermission(actor, 'users.read')
  return prisma.$transaction(
    async (tx) => {
      const u = await tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          nickname: true,
          avatarUrl: true,
          role: true,
          emailVerified: true,
          createdAt: true,
          updatedAt: true,
          lastLoginAt: true,
          merchant: { select: { id: true, name: true, status: true, lifecycleVersion: true } },
        },
      })
      if (!u) throw notFound('用户不存在')
      const status = await accountStatus(userId, tx)
      const ban = await tx.accountBan.findFirst({ where: { userId, ...effectiveBanWhere() } })
      const sourcesAllowed = auth.permissions.includes('points.read')
      const account = sourcesAllowed
        ? await tx.pointAccount.findUnique({ where: { userId } })
        : null
      const stats = auth.permissions.includes('orders.read')
        ? ((
            await tx.$queryRaw<
              Array<Parameters<typeof statsDto>[0]>
            >`${orderStatsQuery(Prisma.sql`WHERE o."userId"=${userId}`)}`
          )[0] ?? {})
        : null
      const [inviter, inviteeCount, session, activeDay] = await Promise.all([
        tx.inviteRelation.findFirst({ where: { inviteeId: userId }, select: { inviterId: true } }),
        tx.inviteRelation.count({ where: { inviterId: userId } }),
        tx.refreshToken.findFirst({
          where: { userId },
          select: { lastUsedAt: true },
          orderBy: { lastUsedAt: 'desc' },
        }),
        tx.userActiveDay.findFirst({ where: { userId }, orderBy: { day: 'desc' } }),
      ])
      const { merchant, ...identity } = u
      return {
        user: { ...identity, accountStatus: status, status: legacyStatus(status) },
        ban: ban ? serializeBan(ban) : null,
        merchant,
        wallet: account
          ? {
              balance: account.balance,
              frozenBalance: account.frozenBalance,
              sources: (await accountSources(tx, userId)).map((s) => ({
                origin: s.origin,
                availablePoints: s.available,
                frozenPoints: s.frozen,
              })),
            }
          : null,
        stats: stats ? statsDto(stats) : null,
        invites: { inviterUserId: inviter?.inviterId ?? null, inviteeCount },
        activity: {
          lastLoginAt: u.lastLoginAt,
          lastSessionUsedAt: session?.lastUsedAt ?? null,
          lastActiveDay: activeDay?.day ?? null,
        },
        sections: {
          orders: auth.permissions.includes('orders.read'),
          pointLogs: sourcesAllowed,
          sessions: true,
          referrals: true,
          securityEvents: auth.permissions.includes('audit.details.read'),
          audit: auth.permissions.includes('audit.read'),
        },
        asOf: new Date().toISOString(),
      }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )
}
export async function userSection(
  actor: number,
  userId: number,
  section: string,
  query: { cursor?: string; pageSize: number },
) {
  const permissions = {
    orders: 'orders.read',
    'point-logs': 'points.read',
    sessions: 'users.read',
    referrals: 'users.read',
    'security-events': 'audit.details.read',
    audit: 'audit.read',
    bans: 'users.ban',
  } as const
  const permission = permissions[section as keyof typeof permissions]
  if (!permission) throw notFound()
  await assertPermission(actor, permission)
  if (!(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })))
    throw notFound('用户不存在')
  const scope = `user:${userId}:${section}`,
    c = decodeCursor(
      query.cursor,
      scope,
      section === 'sessions' || section === 'bans' ? 'uuid' : 'integer',
    ),
    size = query.pageSize
  if (
    c &&
    (section === 'bans' || section === 'sessions'
      ? !/^[0-9a-f-]{36}$/i.test(String(c.id))
      : !Number.isSafeInteger(Number(c.id)) || Number(c.id) <= 0)
  )
    throw badRequest('分页游标无效')
  const after = c
    ? { OR: [{ createdAt: { lt: c.time } }, { createdAt: c.time, id: { lt: Number(c.id) } }] }
    : {}
  const afterUuid = c
    ? { OR: [{ createdAt: { lt: c.time } }, { createdAt: c.time, id: { lt: String(c.id) } }] }
    : {}
  let rows: any[] = []
  if (section === 'orders') {
    const orders = await prisma.order.findMany({
      where: { userId, ...after },
      select: {
        id: true,
        orderNo: true,
        productNameSnapshot: true,
        product: { select: { name: true } },
        status: true,
        price: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: size + 1,
    })
    const ops = orders.length
      ? await prisma.walletOperation.findMany({
          where: {
            userId,
            sourceKind: 'order',
            sourceId: { in: orders.map((o) => String(o.id)) },
            kind: { in: ['spend', 'capture', 'refund', 'legacy_refund'] },
          },
          select: { sourceId: true, kind: true, amount: true },
        })
      : []
    rows = orders.map(({ product, productNameSnapshot, status, ...o }) => ({
      ...o,
      status: status === 'completed' ? 'delivered' : status,
      productName: productNameSnapshot ?? product.name,
      chargedPoints: ops
        .filter((x) => x.sourceId === String(o.id) && ['spend', 'capture'].includes(x.kind))
        .reduce((n, x) => n + x.amount, 0),
      refundedPoints: ops
        .filter((x) => x.sourceId === String(o.id) && ['refund', 'legacy_refund'].includes(x.kind))
        .reduce((n, x) => n + x.amount, 0),
    }))
  } else if (section === 'point-logs') {
    const logs = await prisma.pointLog.findMany({
      where: { userId, ...after },
      include: { walletOperation: { select: { id: true, kind: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: size + 1,
    })
    rows = logs.map(({ walletOperation, growthEligible, bucket: _bucket, ...r }) => ({
      ...r,
      operationId: walletOperation?.id ?? null,
      origin: null,
    }))
  } else if (section === 'sessions') {
    const now = new Date()
    const adminCutoff = legacyAdminSessionStartCutoff(now)
    const rawRows = await prisma.$queryRaw<SessionFamilySqlRow[]>`
      WITH ranked AS (
        SELECT
          rt."sessionId"::text AS id,
          MIN(rt."sessionStartedAt") OVER (
            PARTITION BY rt."userId", rt."sessionId"
          ) AS "createdAt",
          rt."lastUsedAt",
          rt."expiresAt",
          rt."absoluteExpiresAt",
          rt."revokedAt",
          rt."revokeReason",
          FIRST_VALUE(
            CASE
              WHEN rt."revokeReason" IS NOT NULL AND rt."revokeReason" <> 'refresh_rotation'
                THEN rt."revokeReason"
              ELSE NULL
            END
          ) OVER (
            PARTITION BY rt."userId", rt."sessionId"
            ORDER BY
              CASE
                WHEN rt."revokeReason" IN (${Prisma.join(SESSION_REVOCATION_REASONS)})
                  THEN 0
                ELSE 1
              END ASC,
              rt."revokedAt" DESC NULLS LAST,
              rt."id" DESC
          ) AS "familyTerminalReason",
          rt."deviceLabel",
          rt."ipHint",
          rt."ip",
          rt."userAgent",
          rt."revoked",
          u."role",
          rt."sessionStartedAt",
          ROW_NUMBER() OVER (
            PARTITION BY rt."userId", rt."sessionId"
            ORDER BY
              CASE
                WHEN rt."revoked" = false
                  AND rt."expiresAt" > (${now} AT TIME ZONE 'UTC')
                  AND (rt."absoluteExpiresAt" IS NULL OR rt."absoluteExpiresAt" > (${now} AT TIME ZONE 'UTC'))
                  AND NOT (
                    rt."absoluteExpiresAt" IS NULL
                    AND u."role" = 'admin'
                    AND rt."sessionStartedAt" <= (${adminCutoff} AT TIME ZONE 'UTC')
                  )
                  THEN 0
                ELSE 1
              END ASC,
              rt."lastUsedAt" DESC,
              rt."createdAt" DESC,
              rt."id" DESC
          ) AS rn
        FROM "RefreshToken" rt
        JOIN "User" u ON u."id" = rt."userId"
        WHERE rt."userId" = ${userId}
      ),
      families AS (
        SELECT
          id,
          "createdAt",
          "lastUsedAt",
          "expiresAt",
          "absoluteExpiresAt",
          "revokedAt",
          "revokeReason",
          "familyTerminalReason",
          "deviceLabel",
          "ipHint",
          "ip",
          "userAgent",
          "revoked",
          CASE
            WHEN "revokeReason" = 'expired' THEN 'expired'
            WHEN "revoked" THEN 'revoked'
            WHEN "expiresAt" <= (${now} AT TIME ZONE 'UTC') THEN 'expired'
            WHEN "absoluteExpiresAt" IS NOT NULL AND "absoluteExpiresAt" <= (${now} AT TIME ZONE 'UTC') THEN 'expired'
            WHEN "absoluteExpiresAt" IS NULL
              AND "role" = 'admin'
              AND "sessionStartedAt" <= (${adminCutoff} AT TIME ZONE 'UTC')
              THEN 'expired'
            ELSE 'active'
          END AS "status"
        FROM ranked
        WHERE rn = 1
      )
      SELECT *
      FROM families
      ${c ? Prisma.sql`WHERE ("createdAt", id) < ((${c.time} AT TIME ZONE 'UTC'), ${String(c.id)})` : Prisma.empty}
      ORDER BY "createdAt" DESC, id DESC
      LIMIT ${size + 1}
    `
    rows = rawRows.map((row) => {
      const deviceLabel = row.deviceLabel
        ? normalizeStoredDeviceLabel(row.deviceLabel)
        : sessionDeviceLabel(row.userAgent)
      const ipHint = normalizeStoredIpHint(row.ipHint, row.ip)
      const rawReason = row.revokeReason === 'refresh_rotation'
        ? row.familyTerminalReason
        : row.revokeReason
      const safeReason = sanitizeSessionRevokeReason(rawReason)
      const revokeReason = row.status === 'active'
        ? null
        : row.status === 'expired'
          ? (safeReason === 'expired' ? 'expired' : null)
          : safeReason
      return {
        id: row.id,
        deviceName: deviceLabel,
        deviceLabel,
        ipHint,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        expiresAt: row.expiresAt,
        absoluteExpiresAt: row.absoluteExpiresAt ?? null,
        revoked: row.revoked,
        revokedAt: row.revoked ? (row.revokedAt ?? null) : null,
        revokeReason,
        status: row.status,
      }
    })
  } else if (section === 'referrals') {
    const relations = await prisma.inviteRelation.findMany({
      where: { OR: [{ inviteeId: userId }, { inviterId: userId }], AND: after },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: size + 1,
    })
    rows = relations.map((r) => ({
      id: r.id,
      inviterUserId: r.inviterId,
      inviteeUserId: r.inviteeId,
      status: r.status,
      createdAt: r.createdAt,
    }))
  } else if (section === 'security-events') {
    const events = await prisma.securityEvent.findMany({
      where: { userId, ...after },
      select: {
        id: true,
        type: true,
        sessionId: true,
        deviceHint: true,
        detailSafe: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: size + 1,
    })
    rows = events.map(projectAdminSecurityEvent)
  } else if (section === 'audit') {
    const logs = await prisma.adminLog.findMany({
      where: { targetType: 'user', targetId: userId, ...after },
      select: {
        id: true,
        adminUserId: true,
        action: true,
        actionCode: true,
        targetType: true,
        targetId: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: size + 1,
    })
    rows = logs.map(({ adminUserId, ...r }) => ({ ...r, adminId: adminUserId }))
  } else if (section === 'bans')
    rows = (
      await prisma.accountBan.findMany({
        where: { userId, ...afterUuid },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: size + 1,
      })
    ).map(serializeBan)
  return cursorPage(rows, size, scope)
}

/**
 * On-demand admin lookup of encrypted first-login and latest-refresh network
 * snapshots for one session family. Requires both `users.read` and
 * `users.network.read`, verifies user ownership (404 on mismatch), and writes
 * a mandatory `AdminLog` entry in the same transaction before returning data.
 */
export async function getAdminUserSessionNetwork(
  actor: number,
  userId: number,
  sessionId: string,
  nowProvider: () => Date = () => new Date(),
) {
  try {
    await assertPermission(actor, 'users.read')
    await assertPermission(actor, 'users.network.read')
  } catch (err) {
    adminNetworkAccessTotal.inc({ target: 'session', outcome: 'denied' })
    throw err
  }

  const detail = await prisma.$transaction(async (tx) => {
    await assertPermission(actor, 'users.read', tx)
    await assertPermission(actor, 'users.network.read', tx)

    const sessionRow = await tx.refreshToken.findFirst({
      where: { userId, sessionId },
      select: { id: true },
    })
    if (!sessionRow) {
      adminNetworkAccessTotal.inc({ target: 'session', outcome: 'not_found' })
      throw notFound('会话不存在')
    }

    const { login, latest, availability, count } = await readSessionNetworkSnapshots(
      tx,
      userId,
      sessionId,
      nowProvider,
    )
    try {
      await writeGovernanceAudit(tx, actor, 'user.session.network.viewed', 'user', userId, {
        source: 'session',
        sessionId,
        count,
      })
    } catch (err) {
      adminNetworkAccessTotal.inc({ target: 'session', outcome: 'audit_failed' })
      throw err
    }

    return {
      sessionId,
      login,
      latest,
      availability,
    }
  })

  adminNetworkAccessTotal.inc({ target: 'session', outcome: 'allowed' })
  return detail
}

/**
 * On-demand admin lookup of the encrypted request network snapshot bound to one
 * security event. Requires `users.read`, `audit.details.read`, and
 * `users.network.read`, verifies user ownership (404 on mismatch), and writes a
 * mandatory `AdminLog` entry in the same transaction before returning data.
 */
export async function getAdminUserSecurityEventNetwork(
  actor: number,
  userId: number,
  eventId: number,
  nowProvider: () => Date = () => new Date(),
) {
  try {
    await assertPermission(actor, 'users.read')
    await assertPermission(actor, 'audit.details.read')
    await assertPermission(actor, 'users.network.read')
  } catch (err) {
    adminNetworkAccessTotal.inc({ target: 'security_event', outcome: 'denied' })
    throw err
  }

  const detail = await prisma.$transaction(async (tx) => {
    await assertPermission(actor, 'users.read', tx)
    await assertPermission(actor, 'audit.details.read', tx)
    await assertPermission(actor, 'users.network.read', tx)

    const event = await tx.securityEvent.findFirst({
      where: { id: eventId, userId },
      select: { id: true },
    })
    if (!event) {
      adminNetworkAccessTotal.inc({ target: 'security_event', outcome: 'not_found' })
      throw notFound('安全事件不存在')
    }

    const { network, availability, count } = await readSecurityEventNetworkSnapshot(
      tx,
      userId,
      eventId,
      nowProvider,
    )
    try {
      await writeGovernanceAudit(tx, actor, 'user.security_event.network.viewed', 'user', userId, {
        source: 'security_event',
        eventId,
        count,
      })
    } catch (err) {
      adminNetworkAccessTotal.inc({ target: 'security_event', outcome: 'audit_failed' })
      throw err
    }

    return {
      eventId,
      network,
      availability,
    }
  })

  adminNetworkAccessTotal.inc({ target: 'security_event', outcome: 'allowed' })
  return detail
}
