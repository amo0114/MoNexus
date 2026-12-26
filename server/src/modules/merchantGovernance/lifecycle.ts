import type { Prisma, Merchant } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { getSystemConfigValue } from '../../lib/systemConfig.js'
import { forbidden, notFound, badRequest, emailVerificationRequired } from '../../lib/httpError.js'
import {
  clearPresenceForRevokedSessions,
  syncPresenceAfterShopGovernanceChange,
} from '../../lib/csPresenceSync.js'
import {
  lockUserRefreshSessionMutations,
  revokeAllUserRefreshTokensInTx,
  type SessionRequestMetadata,
} from '../auth/sessionService.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { assertPermission } from '../adminAuthorization/service.js'
import { governanceConflict, requestHash, writeGovernanceAudit } from '../governance/common.js'

import { ACTIVE_MERCHANT_STAFF_BLOCKER, merchantCapabilities, selfMerchantApplicationAccess, selfMerchantCapabilities } from './accessPolicy.js'

const staffWhere = { status: 'active' } as const
const applicantSelect = {
  role: true,
  emailVerified: true,
  merchantStaffRoles: { where: staffWhere, take: 1, select: { id: true } },
} satisfies Prisma.UserSelect

export async function merchantApplication(
  userId: number,
  db: Prisma.TransactionClient = prisma,
  admin = false,
) {
  const [m, account, banned, emailRequired] = await Promise.all([
    db.merchant.findUnique({
      where: { userId },
      include: {
        applications: { orderBy: { version: 'desc' }, take: 1 },
        lifecycleEvents: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    }),
    db.user.findUnique({ where: { id: userId }, select: applicantSelect }),
    isAccountBanned(userId, db),
    admin ? Promise.resolve(false) : getSystemConfigValue('emailVerificationRequiredForValue', db).then(v => v === 1),
  ])
  const role = account?.role ?? null
  const activeStaff = Boolean(account?.merchantStaffRoles.length)
  const access = selfMerchantApplicationAccess({
    role, banned, activeStaff, merchantStatus: m?.status ?? null,
    emailVerified: account?.emailVerified != null, emailRequired,
  })
  const reviewBlocked = banned || role === 'admin' || !role
  const reviewActions = reviewBlocked ? []
    : m?.status === 'pending' ? (activeStaff ? ['reject'] : ['approve', 'reject'])
      : m?.status === 'active' ? ['suspend'] : m?.status === 'suspended' ? ['restore'] : []
  return {
    merchantId: m?.id ?? null,
    status: m?.status ?? null,
    lifecycleVersion: m?.lifecycleVersion ?? 0,
    applicationVersion: m?.currentApplicationVersion ?? 0,
    currentApplication: m?.applications[0] ?? null,
    history: m?.lifecycleEvents.map(({ requestKey, requestHash, evidenceRef, ...e }) => e) ?? [],
    merchantCapabilities: admin ? merchantCapabilities(m?.status ?? null, banned, role)
      : selfMerchantCapabilities(m?.status ?? null, banned, role, access),
    allowedActions: admin ? reviewActions : access.allowedActions,
    blockers: admin
      ? (reviewBlocked ? access.blockers : m?.status === 'pending' && activeStaff ? [ACTIVE_MERCHANT_STAFF_BLOCKER] : [])
      : access.blockers,
  }
}

async function adminApplication(
  userId: number,
  db: Prisma.TransactionClient,
  permissions: string[],
) {
  const application = await merchantApplication(userId, db, true)
  return {
    ...application,
    allowedActions: application.allowedActions.filter((action) =>
      permissions.includes(
        ['suspend', 'restore'].includes(action) ? 'merchants.suspend' : 'merchants.review',
      ),
    ),
  }
}
async function baseline(tx: Prisma.TransactionClient, m: Merchant) {
  if (m.currentApplicationVersion > 0) return m
  await tx.merchantApplicationRevision.create({
    data: {
      merchantId: m.id,
      version: 1,
      name: m.name,
      description: m.description ?? '',
      contactEmail: m.contactEmail ?? '',
      contactPhone: m.contactPhone ?? '',
      isLegacyBaseline: true,
      submittedAt: new Date(),
    },
  })
  return tx.merchant.update({ where: { id: m.id }, data: { currentApplicationVersion: 1 } })
}
export async function submitMerchantApplication(
  userId: number,
  data: { name: string; description?: string; contactEmail?: string; contactPhone?: string },
  key: string,
  expectedLifecycleVersion?: number,
) {
  return prisma.$transaction(async (tx) => {
    await lockUserRefreshSessionMutations(tx, userId)
    const [user, banned, emailRequired] = await Promise.all([
      tx.user.findUnique({ where: { id: userId }, select: applicantSelect }),
      isAccountBanned(userId, tx),
      getSystemConfigValue('emailVerificationRequiredForValue', tx).then(v => v === 1),
    ])
    let m = await tx.merchant.findUnique({ where: { userId } })
    if (m) await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id=${m.id} FOR UPDATE`
    const access = selfMerchantApplicationAccess({
      role: user?.role ?? null, banned, merchantStatus: m?.status ?? null,
      activeStaff: Boolean(user?.merchantStaffRoles.length),
      emailVerified: user?.emailVerified != null, emailRequired,
    })
    const blocker = access.blockers[0]
    if (blocker && access.allowedActions.length === 0) {
      if (blocker.code === 'EMAIL_VERIFICATION_REQUIRED') throw emailVerificationRequired(blocker.message)
      throw forbidden(blocker.message)
    }
    const hash = requestHash({ userId, data, expectedLifecycleVersion })
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`merchant-event:${key}`}, 0))`
    const prior = await tx.merchantLifecycleEvent.findUnique({ where: { requestKey: key } })
    if (prior) {
      if (prior.requestHash !== hash)
        throw governanceConflict('IDEMPOTENCY_KEY_REUSED', '幂等键已经使用')
      return merchantApplication(userId, tx)
    }
    if (
      m &&
      (m.status !== 'rejected' ||
        expectedLifecycleVersion === undefined ||
        m.lifecycleVersion !== expectedLifecycleVersion)
    )
      throw governanceConflict('STATE_CONFLICT', '申请状态或版本已经变化')
    if (!m && expectedLifecycleVersion !== undefined) throw notFound('尚无可重新提交的申请')
    const fromStatus = m?.status ?? null
    if (m) m = await baseline(tx, m)
    m = m
      ? await tx.merchant.update({
          where: { id: m.id, lifecycleVersion: expectedLifecycleVersion },
          data: {
            ...data,
            status: 'pending',
            lifecycleVersion: { increment: 1 },
            currentApplicationVersion: { increment: 1 },
          },
        })
      : await tx.merchant.create({ data: { userId, ...data, currentApplicationVersion: 1 } })
    const application = await tx.merchantApplicationRevision.create({
      data: {
        merchantId: m.id,
        version: m.currentApplicationVersion,
        name: m.name,
        description: m.description ?? '',
        contactEmail: m.contactEmail ?? '',
        contactPhone: m.contactPhone ?? '',
        submittedByUserId: userId,
      },
    })
    await tx.merchantLifecycleEvent.create({
      data: {
        merchantId: m.id,
        applicationRevisionId: application.id,
        action: fromStatus ? 'resubmit' : 'submit',
        fromStatus,
        toStatus: 'pending',
        reasonCode: fromStatus ? 'resubmitted' : 'submitted',
        note: '',
        actorUserId: userId,
        requestKey: key,
        requestHash: hash,
        versionAfter: m.lifecycleVersion,
      },
    })
    return merchantApplication(userId, tx)
  })
}
export type MerchantDecision = {
  expectedLifecycleVersion?: number
  applicationVersion?: number
  reasonCode: string
  note: string
  evidenceRef?: string | null
}
export async function decideMerchant(
  actor: number,
  id: number,
  action: 'approve' | 'reject' | 'suspend' | 'restore',
  input: MerchantDecision,
  key?: string,
  metadata?: SessionRequestMetadata,
) {
  let postCommit: {
    ownerUserId: number
    revokedSessionIds: string[]
    alreadyNotifiedMerchantUserIds: number[]
  } | null = null

  const response = await prisma.$transaction(async (tx) => {
    postCommit = null
    const auth = await assertPermission(
      actor,
      ['suspend', 'restore'].includes(action) ? 'merchants.suspend' : 'merchants.review',
      tx,
    )
    const pointer = await tx.merchant.findUnique({ where: { id }, select: { userId: true } })
    if (!pointer) throw notFound('商家不存在')
    await lockUserRefreshSessionMutations(tx, pointer.userId)
    await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id=${id} FOR UPDATE`
    let m = await tx.merchant.findUniqueOrThrow({ where: { id } })
    const hash = requestHash({ actor, id, action, input })
    const actualKey = key ?? `legacy-merchant:${actor}:${id}:${action}:${m.lifecycleVersion}`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`merchant-event:${actualKey}`}, 0))`
    const prior = await tx.merchantLifecycleEvent.findUnique({ where: { requestKey: actualKey } })
    if (prior) {
      if (prior.requestHash !== hash)
        throw governanceConflict('IDEMPOTENCY_KEY_REUSED', '幂等键已经使用')
      return adminApplication(pointer.userId, tx, auth.permissions)
    }
    if (
      input.expectedLifecycleVersion !== undefined &&
      m.lifecycleVersion !== input.expectedLifecycleVersion
    )
      throw governanceConflict('STATE_CONFLICT', '商家生命周期版本已经变化')
    m = await baseline(tx, m)
    const expectedFrom = {
      approve: 'pending',
      reject: 'pending',
      suspend: 'active',
      restore: 'suspended',
    }[action]
    if (m.status !== expectedFrom) throw governanceConflict('STATE_CONFLICT', '商家状态已经变化')
    if (
      ['approve', 'reject'].includes(action) &&
      input.applicationVersion !== undefined &&
      input.applicationVersion !== m.currentApplicationVersion
    )
      throw governanceConflict('APPLICATION_VERSION_CHANGED', '申请资料已经变化')
    const user = await tx.user.findUniqueOrThrow({
      where: { id: m.userId },
      select: applicantSelect,
    })
    if (user.role === 'admin') throw badRequest('不能通过商家审核改写管理员身份')
    if (['approve', 'restore'].includes(action) && (await isAccountBanned(m.userId, tx)))
      throw forbidden('封禁账号不能激活商家')
    // A legacy pending application never silently moves an active employee to a new shop.
    if (action === 'approve' && user.merchantStaffRoles.length > 0)
      throw governanceConflict('STATE_CONFLICT', ACTIVE_MERCHANT_STAFF_BLOCKER.message)
    const nextStatus = {
      approve: 'active',
      reject: 'rejected',
      suspend: 'suspended',
      restore: 'active',
    }[action]
    const updated = await tx.merchant.update({
      where: { id, status: expectedFrom, lifecycleVersion: m.lifecycleVersion },
      data: {
        status: nextStatus,
        lifecycleVersion: { increment: 1 },
        ...(['approve', 'restore'].includes(action)
          ? { approvedAt: new Date(), approvedBy: actor }
          : {}),
      },
    })
    // The held Merchant write lock also serializes invite creation and claim.
    // On restore, rule out surviving links from shops suspended before this policy.
    // Keep used/expired rows, current staff, and existing support work unchanged.
    if (action === 'suspend' || action === 'restore') {
      await tx.$executeRaw`
        UPDATE "MerchantStaffInvite" SET "revokedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
        WHERE "merchantId" = ${id} AND "usedAt" IS NULL AND "revokedAt" IS NULL
          AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')`
    }
    if (['approve', 'restore'].includes(action))
      await tx.user.update({ where: { id: m.userId }, data: { role: 'merchant' } })
    const revoked = action !== 'reject'
      ? await revokeAllUserRefreshTokensInTx(m.userId, tx, 'revoke_all', metadata)
      : { revokedCount: 0, revokedSessionIds: [] as string[] }
    const application = ['approve', 'reject'].includes(action)
      ? await tx.merchantApplicationRevision.findUniqueOrThrow({
          where: { merchantId_version: { merchantId: id, version: m.currentApplicationVersion } },
        })
      : null
    await tx.merchantLifecycleEvent.create({
      data: {
        merchantId: id,
        applicationRevisionId: application?.id,
        action,
        fromStatus: expectedFrom,
        toStatus: nextStatus,
        reasonCode: input.reasonCode,
        note: input.note,
        evidenceRef: input.evidenceRef,
        actorUserId: actor,
        requestKey: actualKey,
        requestHash: hash,
        versionAfter: updated.lifecycleVersion,
      },
    })
    await writeGovernanceAudit(tx, actor, `merchant.${action}`, 'merchant', id, {
      reasonCode: input.reasonCode,
      note: input.note,
      fromStatus: expectedFrom,
      toStatus: nextStatus,
      versionAfter: updated.lifecycleVersion,
    })
    // E5: proactively signal owner + active staff to re-sync capabilities (suspended keeps manual support, disables AI/new pre-sales).
    const activeStaff = await tx.merchantStaff.findMany({
      where: { merchantId: id, status: 'active' },
      select: { userId: true },
    })
    const notifiedMemberIds = [m.userId, ...activeStaff.map((s) => s.userId)]
    await emitCsSyncInTx(
      tx,
      notifiedMemberIds,
      'merchant',
      `merchant_${action}`,
    )
    postCommit = {
      ownerUserId: m.userId,
      revokedSessionIds: revoked.revokedSessionIds,
      alreadyNotifiedMerchantUserIds: notifiedMemberIds,
    }
    return adminApplication(m.userId, tx, auth.permissions)
  })

  if (postCommit) {
    const info = postCommit as {
      ownerUserId: number
      revokedSessionIds: string[]
      alreadyNotifiedMerchantUserIds: number[]
    }
    let existingOriginSeq: number | undefined
    if (info.revokedSessionIds.length > 0) {
      const clearOutcomes = await clearPresenceForRevokedSessions(info.ownerUserId, info.revokedSessionIds, {
        trigger: `merchant_${action}`,
        extraAffectedMerchantIds: [id],
        skipReconcileMerchantIds: [id],
        forceFullByMerchant: new Map([[id, info.alreadyNotifiedMerchantUserIds.length === 0]]),
      })
      const shopClear = clearOutcomes.get(id)
      if (shopClear?.transitioned && shopClear.originSeq > 0) {
        existingOriginSeq = shopClear.originSeq
      }
    }
    await syncPresenceAfterShopGovernanceChange({
      merchantId: id,
      trigger: `merchant_${action}`,
      alreadyNotifiedMerchantUserIds: info.alreadyNotifiedMerchantUserIds,
      ...(existingOriginSeq !== undefined ? { existingOriginSeq } : {}),
    })
  }

  return response
}
