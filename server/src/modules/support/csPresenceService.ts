import { randomBytes } from 'node:crypto'
import { config } from '../../config/index.js'
import { buildDutyTenureKey } from '../../lib/csAccessPolicy.js'
import {
  heartbeatMemberLease,
  isPresenceRedisEnabled,
  normalizeSidScope,
  releaseMemberLease,
  type CsPresenceMode,
  type PresenceVisibility,
} from '../../lib/csPresence.js'
import {
  readDegradedMerchantShopPresence,
  readMerchantShopPresence,
  readMerchantShopPresenceWithMode,
  reconcileAndPublishShopPresence,
  type MerchantShopPresenceView,
} from '../../lib/csPresenceSync.js'
import { forbidden, HttpError } from '../../lib/httpError.js'
import { logger } from '../../lib/logger.js'
import { csPresenceEventsTotal } from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { activeRefreshTokenWhere } from '../auth/sessionService.js'
import { resolveMerchantMember, type MerchantMember } from './merchantMembers.js'

/**
 * Post-write live session + ban + membership re-verification (lock-free, `design.md §4.1`).
 * Ensures a concurrent logout/ban/revocation racing with `HEARTBEAT_LEASE_LUA` cannot leave
 * a live lease behind.
 */
async function verifyLiveSessionAndMember(input: {
  userId: number
  sid: string | undefined
  merchantId: number
  expectedTenureKey: string
}): Promise<{ ok: true } | { ok: false; code: 'SESSION_REVOKED' | 'FORBIDDEN' }> {
  const now = new Date()
  const [userBanned, liveMember, activeSession] = await Promise.all([
    isAccountBanned(input.userId),
    resolveMerchantMember(input.userId),
    input.sid
      ? prisma.refreshToken.findFirst({
          where: {
            userId: input.userId,
            sessionId: input.sid,
            ...activeRefreshTokenWhere(now),
          },
          select: { id: true },
        })
      : Promise.resolve({ id: 1 }),
  ])

  if (input.sid && !activeSession) {
    return { ok: false, code: 'SESSION_REVOKED' }
  }
  if (userBanned) {
    return { ok: false, code: 'FORBIDDEN' }
  }
  if (
    !liveMember
    || liveMember.merchantId !== input.merchantId
    || !liveMember.canRead
    || buildDutyTenureKey(liveMember) !== input.expectedTenureKey
  ) {
    return { ok: false, code: 'FORBIDDEN' }
  }
  return { ok: true }
}

async function rollbackHeartbeatLease(input: {
  merchantId: number
  userId: number
  sidScope: string
  leaseId: string
  dutyTenureKey: string
  writeToken: string
}): Promise<void> {
  try {
    const rollback = await releaseMemberLease({
      merchantId: input.merchantId,
      userId: input.userId,
      sidScope: input.sidScope,
      leaseId: input.leaseId,
      expectedTenureKey: input.dutyTenureKey,
      expectedWriteToken: input.writeToken,
    })
    if (rollback.needsReconcile) {
      void reconcileAndPublishShopPresence(input.merchantId, {
        trigger: 'presence_rollback',
      }).catch(() => {})
    }
  } catch (rollbackErr) {
    csPresenceEventsTotal.inc({ event: 'heartbeat_rollback', outcome: 'error' })
    logger.warn(
      { err: rollbackErr, merchantId: input.merchantId, userId: input.userId },
      'presence rollback failed',
    )
  }
}

export async function heartbeatMerchantPresence(
  member: MerchantMember,
  sid: string | undefined,
  input: {
    leaseId: string
    expectedTenureKey: string
    visibility: PresenceVisibility
  },
): Promise<{
  ok: boolean
  presenceMode: CsPresenceMode
  leaseId: string
  dutyTenureKey: string
  activeLeaseCount: number | null
  leaseExpiresAt: string | null
  leaseTtlMs: number
  heartbeatIntervalMs: number
  shopPresence: MerchantShopPresenceView | null
}> {
  const dutyTenureKey = buildDutyTenureKey(member)
  if (input.expectedTenureKey !== dutyTenureKey) {
    throw new HttpError(409, 'STATE_CONFLICT', '当前任职期或店铺状态已变更，请刷新后重试')
  }

  const viewer = {
    merchantId: member.merchantId,
    userId: member.userId,
    isOwner: member.memberRole === 'owner',
  }

  if (!isPresenceRedisEnabled()) {
    const shopPresence = await readMerchantShopPresence(viewer)
    return {
      ok: false,
      presenceMode: 'disabled',
      leaseId: input.leaseId,
      dutyTenureKey,
      activeLeaseCount: null,
      leaseExpiresAt: null,
      leaseTtlMs: config.csPresence.leaseTtlMs,
      heartbeatIntervalMs: config.csPresence.heartbeatIntervalMs,
      shopPresence,
    }
  }

  const sidScope = normalizeSidScope(sid)
  const staffIdNum = member.memberRole === 'owner' ? 0 : (member.staffId ?? 0)
  // Per-heartbeat unique write token so a stalled heartbeat rollback can NEVER delete a newer
  // concurrent heartbeat's renewed lease on the same (sid, leaseId, tenure) (R2-P1-01).
  const writeToken = randomBytes(12).toString('hex')

  let hbResult
  try {
    hbResult = await heartbeatMemberLease({
      merchantId: member.merchantId,
      userId: member.userId,
      sidScope,
      leaseId: input.leaseId,
      tenureKey: dutyTenureKey,
      staffIdNum,
      visibility: input.visibility,
      writeToken,
    })
  } catch (err) {
    logger.warn({ err, merchantId: member.merchantId, userId: member.userId }, 'presence heartbeat degraded')
    csPresenceEventsTotal.inc({ event: 'heartbeat', outcome: 'degraded' })
    const shopPresence = await readDegradedMerchantShopPresence(viewer).catch(() => null)
    return {
      ok: false,
      presenceMode: 'degraded',
      leaseId: input.leaseId,
      dutyTenureKey,
      activeLeaseCount: null,
      leaseExpiresAt: null,
      leaseTtlMs: config.csPresence.leaseTtlMs,
      heartbeatIntervalMs: config.csPresence.heartbeatIntervalMs,
      shopPresence,
    }
  }

  if (hbResult.status === 'SESSION_REVOKED') {
    csPresenceEventsTotal.inc({ event: 'heartbeat', outcome: 'session_revoked' })
    throw new HttpError(401, 'SESSION_REVOKED', '登录会话已失效，请重新登录')
  }
  if (hbResult.status === 'STALE_TENURE') {
    csPresenceEventsTotal.inc({ event: 'heartbeat', outcome: 'stale_tenure' })
    throw new HttpError(409, 'STATE_CONFLICT', '当前任职期或店铺状态已变更，请刷新后重试')
  }

  // Post-write lock-free live session, ban, and membership re-verification.
  // Both explicit rejections AND unexpected PG verification failures MUST roll back the lease.
  let verified: { ok: true } | { ok: false; code: 'SESSION_REVOKED' | 'FORBIDDEN' }
  try {
    verified = await verifyLiveSessionAndMember({
      userId: member.userId,
      sid,
      merchantId: member.merchantId,
      expectedTenureKey: dutyTenureKey,
    })
  } catch (verifyErr) {
    csPresenceEventsTotal.inc({ event: 'heartbeat_verify', outcome: 'error' })
    await rollbackHeartbeatLease({
      merchantId: member.merchantId,
      userId: member.userId,
      sidScope,
      leaseId: input.leaseId,
      dutyTenureKey,
      writeToken,
    })
    throw verifyErr
  }

  if (!verified.ok) {
    await rollbackHeartbeatLease({
      merchantId: member.merchantId,
      userId: member.userId,
      sidScope,
      leaseId: input.leaseId,
      dutyTenureKey,
      writeToken,
    })
    if (verified.code === 'SESSION_REVOKED') {
      csPresenceEventsTotal.inc({ event: 'heartbeat', outcome: 'session_revoked' })
      throw new HttpError(401, 'SESSION_REVOKED', '登录会话已失效，请重新登录')
    }
    csPresenceEventsTotal.inc({ event: 'heartbeat', outcome: 'forbidden' })
    throw forbidden('店铺或账号当前不可访问客服工作台')
  }

  csPresenceEventsTotal.inc({ event: 'heartbeat', outcome: 'ok' })

  let shopPresence: MerchantShopPresenceView | null
  let effectivePresenceMode: CsPresenceMode
  if (hbResult.isEdge) {
    const reconciled = await reconcileAndPublishShopPresence(member.merchantId, {
      trigger: 'presence_online',
      viewer: { userId: member.userId, isOwner: member.memberRole === 'owner' },
    })
    shopPresence = reconciled.shopPresence
    effectivePresenceMode = reconciled.presenceMode
  } else {
    const readRes = await readMerchantShopPresenceWithMode(viewer).catch((err) => {
      logger.warn({ err, merchantId: member.merchantId, userId: member.userId }, 'steady-state presence read degraded')
      csPresenceEventsTotal.inc({ event: 'read', outcome: 'degraded' })
      return { presenceMode: 'degraded' as const, shopPresence: null }
    })
    shopPresence = readRes.shopPresence
    effectivePresenceMode = readRes.presenceMode
  }
  if (shopPresence?.presenceMode === 'degraded') {
    effectivePresenceMode = 'degraded'
  } else if (shopPresence?.presenceMode === 'disabled') {
    effectivePresenceMode = 'disabled'
  }

  const isRedisHealthy = effectivePresenceMode === 'redis'
  return {
    ok: isRedisHealthy,
    presenceMode: effectivePresenceMode,
    leaseId: input.leaseId,
    dutyTenureKey,
    activeLeaseCount: isRedisHealthy ? hbResult.nextCount : null,
    leaseExpiresAt: isRedisHealthy ? new Date(hbResult.expiresAtMs).toISOString() : null,
    leaseTtlMs: config.csPresence.leaseTtlMs,
    heartbeatIntervalMs: config.csPresence.heartbeatIntervalMs,
    shopPresence,
  }
}

/**
 * Minimal authenticated lease release (`requireMerchantMember('any')`).
 * Strictly returns ONLY `{ ok, presenceMode, released }` — ZERO team/member/shop fields!
 */
export async function releaseMerchantPresence(
  member: MerchantMember,
  sid: string | undefined,
  input: {
    leaseId: string
    expectedTenureKey: string
  },
): Promise<{
  ok: boolean
  presenceMode: CsPresenceMode
  released: boolean
}> {
  if (!isPresenceRedisEnabled()) {
    return { ok: true, presenceMode: 'disabled', released: false }
  }

  const sidScope = normalizeSidScope(sid)
  try {
    const res = await releaseMemberLease({
      merchantId: member.merchantId,
      userId: member.userId,
      sidScope,
      leaseId: input.leaseId,
      expectedTenureKey: input.expectedTenureKey,
    })
    csPresenceEventsTotal.inc({
      event: 'release',
      outcome: res.status === 'MISMATCH' ? 'mismatch' : res.released ? 'released' : 'noop',
    })
    if (res.needsReconcile) {
      void reconcileAndPublishShopPresence(member.merchantId, {
        trigger: 'presence_offline',
      }).catch((err) => {
        logger.warn({ err, merchantId: member.merchantId }, 'async presence release reconcile failed')
      })
    }
    return {
      ok: true,
      presenceMode: 'redis',
      released: res.released,
    }
  } catch (err) {
    logger.warn({ err, merchantId: member.merchantId, userId: member.userId }, 'presence release degraded')
    csPresenceEventsTotal.inc({ event: 'release', outcome: 'degraded' })
    return {
      ok: false,
      presenceMode: 'degraded',
      released: false,
    }
  }
}

export async function getMerchantPresenceView(
  member: MerchantMember,
): Promise<MerchantShopPresenceView> {
  const view = await readMerchantShopPresence({
    merchantId: member.merchantId,
    userId: member.userId,
    isOwner: member.memberRole === 'owner',
  })
  if (!view) {
    throw forbidden('店铺或成员状态不可用')
  }
  return view
}
