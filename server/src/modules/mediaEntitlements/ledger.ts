import { randomUUID } from 'node:crypto'
import type { MediaEntitlementGrant, MediaPass, Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { badRequest, conflict, notFound } from '../../lib/httpError.js'
import { accountStatus } from '../accountGovernance/status.js'
import { computeMediaPolicyDigest, DAY_MS, resolveMediaSku } from './skuPolicy.js'

export { computeMediaPolicyDigest }

type Tx = Prisma.TransactionClient

export type MediaPassLifecycleState =
  | 'inactive'
  | 'active'
  | 'expiring_soon'
  | 'grace_expired'
  | 'pending_purge'
  | 'purging'
  | 'purged'

export interface MediaPolicyPayload {
  serviceNamespace: string
  userId: number
  policyVersion: number
  allowed: boolean
  accountBanned: boolean
  lifecycleState: MediaPassLifecycleState
  expiresAt: string | null
  graceUntil: string | null
  baseQuotaBytes: string
  effectiveQuotaBytes: string
  purgeGeneration: number
  policyDigest: string
  reason: string
}

/**
 * Safely ensure a user's `MediaPass` row exists and acquire locks in canonical
 * acyclic order: `(Order -> PointAccount ->) advisory(20260727, userId) -> MediaPass`.
 * Acquiring `lockUserGovernanceInTx` serializes first-time provisioning with
 * concurrent account bans so a ban never misses an uncommitted MediaPass row.
 */
export async function ensureAndLockMediaPassInTx(tx: Tx, userId: number): Promise<MediaPass> {
  await lockUserGovernanceInTx(tx, userId)
  await tx.$executeRaw`
    INSERT INTO "MediaPass" (
      "userId", "serviceNamespace", "baseQuotaBytes", "effectiveQuotaBytes",
      "lifecycleState", "policyVersion", "lastGrantSequence", "purgeGeneration",
      "createdAt", "updatedAt"
    )
    VALUES (
      ${userId}, ${config.mediaPass.namespace}, ${config.mediaPass.baseQuotaBytes}, ${config.mediaPass.baseQuotaBytes},
      'inactive', 0, 0, 0, NOW(), NOW()
    )
    ON CONFLICT ("userId") DO NOTHING
  `
  await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "userId" = ${userId} FOR UPDATE`
  return tx.mediaPass.findUniqueOrThrow({ where: { userId } })
}

export function computeEntitlementsFromGrants(
  grants: Array<Pick<MediaEntitlementGrant, 'kind' | 'status' | 'durationDays' | 'quotaBytes' | 'effectiveAt' | 'endsAt' | 'grantSequence'>>,
  baseQuotaBytes: bigint,
  now: Date,
  graceDays: number,
  reminderHours: number,
  manualGraceUntil: Date | null,
  currentLifecycleState: string,
): {
  expiresAt: Date | null
  graceUntil: Date | null
  nextQuotaExpiryAt: Date | null
  effectiveQuotaBytes: bigint
  lifecycleState: MediaPassLifecycleState
  activeQuotaPacks: Array<{ quotaBytes: bigint; endsAt: Date }>
} {
  const activeOrdered = grants
    .filter(g => g.status === 'active')
    .sort((a, b) => a.grantSequence - b.grantSequence)

  let passExpiry: Date | null = null
  const activeQuotaPacks: Array<{ quotaBytes: bigint; endsAt: Date }> = []

  for (const g of activeOrdered) {
    if (g.kind === 'pass_days' || g.kind === 'legacy_grant') {
      const startMs: number = passExpiry && passExpiry.getTime() > g.effectiveAt.getTime()
        ? passExpiry.getTime()
        : g.effectiveAt.getTime()
      passExpiry = new Date(startMs + g.durationDays * DAY_MS)
    } else if (g.kind === 'quota' && g.quotaBytes > 0n) {
      const end = g.endsAt ?? new Date(g.effectiveAt.getTime() + g.durationDays * DAY_MS)
      if (end.getTime() > now.getTime()) {
        activeQuotaPacks.push({ quotaBytes: g.quotaBytes, endsAt: end })
      }
    }
  }

  activeQuotaPacks.sort((a, b) => a.endsAt.getTime() - b.endsAt.getTime())
  const extraQuota = activeQuotaPacks.reduce((acc, p) => acc + p.quotaBytes, 0n)
  const effectiveQuotaBytes = baseQuotaBytes + extraQuota
  const nextQuotaExpiryAt = activeQuotaPacks.length > 0 ? activeQuotaPacks[0].endsAt : null

  if (!passExpiry) {
    const state: MediaPassLifecycleState =
      currentLifecycleState === 'purged' || currentLifecycleState === 'purging'
        ? currentLifecycleState
        : 'inactive'
    return {
      expiresAt: null,
      graceUntil: null,
      nextQuotaExpiryAt: null,
      effectiveQuotaBytes: baseQuotaBytes,
      lifecycleState: state,
      activeQuotaPacks: [],
    }
  }

  const defaultGraceUntil = new Date(passExpiry.getTime() + graceDays * DAY_MS)
  // Only explicit admin grace extensions (`manualGraceUntil`) may extend beyond default graceUntil.
  // Refunding a longer order therefore NEVER inherits the refunded order's old graceUntil.
  const graceUntil =
    manualGraceUntil && manualGraceUntil.getTime() > defaultGraceUntil.getTime()
      ? manualGraceUntil
      : defaultGraceUntil

  const nowMs = now.getTime()
  const expMs = passExpiry.getTime()
  const reminderWindowMs = reminderHours * 60 * 60 * 1000

  let lifecycleState: MediaPassLifecycleState
  if (nowMs < expMs) {
    lifecycleState = expMs - nowMs <= reminderWindowMs ? 'expiring_soon' : 'active'
  } else if (currentLifecycleState === 'purging' || currentLifecycleState === 'purged') {
    lifecycleState = currentLifecycleState
  } else if (nowMs < graceUntil.getTime()) {
    lifecycleState = 'grace_expired'
  } else {
    lifecycleState = 'pending_purge'
  }

  return {
    expiresAt: passExpiry,
    graceUntil,
    nextQuotaExpiryAt,
    effectiveQuotaBytes,
    lifecycleState,
    activeQuotaPacks,
  }
}

export async function recalculateAndEnqueuePolicyInTx(
  tx: Tx,
  pass: MediaPass,
  reason: string,
  now = new Date(),
  overrideManualGraceUntil?: Date | null,
  policyVersionFloor?: number,
  outboxOptions?: {
    eventType?: 'policy_sync' | 'provision_and_sync'
    extraPayload?: Record<string, unknown>
  },
): Promise<{ pass: MediaPass; payload: MediaPolicyPayload }> {
  const grants = await tx.mediaEntitlementGrant.findMany({
    where: { passId: pass.id },
    orderBy: { grantSequence: 'asc' },
  })
  const nextManualGraceUntil =
    overrideManualGraceUntil !== undefined ? overrideManualGraceUntil : pass.manualGraceUntil

  const computed = computeEntitlementsFromGrants(
    grants,
    pass.baseQuotaBytes,
    now,
    config.mediaPass.graceDays,
    config.mediaPass.reminderHours,
    nextManualGraceUntil,
    pass.lifecycleState,
  )

  const governance = await accountStatus(pass.userId, tx)
  const accountBanned = governance === 'banned'
  const allowed =
    !accountBanned &&
    computed.expiresAt !== null &&
    now.getTime() < computed.expiresAt.getTime() &&
    computed.lifecycleState !== 'purging' &&
    computed.lifecycleState !== 'purged'

  const baseVersion =
    policyVersionFloor !== undefined && policyVersionFloor > pass.policyVersion
      ? policyVersionFloor
      : pass.policyVersion
  const nextVersion = baseVersion + 1

  const updated = await tx.mediaPass.update({
    where: { id: pass.id },
    data: {
      expiresAt: computed.expiresAt,
      graceUntil: computed.graceUntil,
      manualGraceUntil: computed.expiresAt ? nextManualGraceUntil : null,
      nextQuotaExpiryAt: computed.nextQuotaExpiryAt,
      effectiveQuotaBytes: computed.effectiveQuotaBytes,
      lifecycleState: computed.lifecycleState,
      policyVersion: nextVersion,
      // Reset reminder marker whenever a renewal extends expiresAt past previous reminder.
      ...(computed.expiresAt &&
      pass.lastReminderExpiresAt &&
      computed.expiresAt.getTime() > pass.lastReminderExpiresAt.getTime()
        ? { lastReminderExpiresAt: null }
        : {}),
    },
  })

  const basePayload = {
    serviceNamespace: updated.serviceNamespace,
    userId: updated.userId,
    allowed,
    accountBanned,
    lifecycleState: computed.lifecycleState,
    expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
    graceUntil: updated.graceUntil ? updated.graceUntil.toISOString() : null,
    baseQuotaBytes: updated.baseQuotaBytes.toString(),
    effectiveQuotaBytes: updated.effectiveQuotaBytes.toString(),
    purgeGeneration: updated.purgeGeneration,
  }
  const payload: MediaPolicyPayload = {
    ...basePayload,
    policyVersion: updated.policyVersion,
    policyDigest: computeMediaPolicyDigest(basePayload),
    reason,
  }

  const outboxEventType = outboxOptions?.eventType ?? 'policy_sync'
  // If the pass has not yet started first-time provisioning (`awaiting_username`),
  // no Emby principal exists in media-core yet; keep PG authoritative without
  // enqueuing a `policy_sync` that would 404 PRINCIPAL_NOT_FOUND.
  if (outboxEventType === 'policy_sync' && updated.provisioningState === 'awaiting_username') {
    return { pass: updated, payload }
  }

  const outboxPayload = outboxOptions?.extraPayload
    ? { ...payload, ...outboxOptions.extraPayload }
    : payload

  await tx.mediaEntitlementOutbox.create({
    data: {
      eventId: randomUUID(),
      passId: updated.id,
      policyVersion: updated.policyVersion,
      eventType: outboxEventType,
      payload: outboxPayload as unknown as Prisma.InputJsonValue,
    },
  })

  return { pass: updated, payload }
}

/**
 * Idempotent grant creation inside an Order delivery transaction.
 * Acquires governance advisory lock + MediaPass lock, verifies subject/SKU
 * consistency on replay, records immutable grant, recalculates authoritative
 * expiry & quota, increments policyVersion, and writes Outbox in the same tx.
 */
export async function grantMediaEntitlementInTx(
  tx: Tx,
  input: {
    userId: number
    orderId: number
    operationKey: string
    sku: string
    effectiveAt?: Date
  },
): Promise<{ pass: MediaPass; grant: MediaEntitlementGrant; expiresAtOverride: Date | null }> {
  const spec = resolveMediaSku(input.sku)
  if (!spec) throw badRequest(`不支持的媒体商品 SKU: ${input.sku}`)

  const pass = await ensureAndLockMediaPassInTx(tx, input.userId)
  if (pass.lifecycleState === 'purging') {
    throw conflict('媒体空间正在清理锁定中，暂无法开通或续费')
  }

  const existing = await tx.mediaEntitlementGrant.findFirst({
    where: { OR: [{ orderId: input.orderId }, { operationKey: input.operationKey }] },
  })
  if (existing) {
    if (
      existing.passId !== pass.id ||
      existing.orderId !== input.orderId ||
      existing.operationKey !== input.operationKey ||
      existing.skuSnapshot !== spec.sku
    ) {
      throw conflict('媒体履约幂等键或订单归属冲突')
    }
    return {
      pass,
      grant: existing,
      expiresAtOverride: existing.kind === 'quota' ? existing.endsAt : pass.expiresAt,
    }
  }

  const now = input.effectiveAt ?? new Date()
  const seq = pass.lastGrantSequence + 1

  let startsAt = now
  let endsAt: Date
  if (spec.kind === 'pass_days') {
    const baseMs = pass.expiresAt && pass.expiresAt.getTime() > now.getTime()
      ? pass.expiresAt.getTime()
      : now.getTime()
    startsAt = new Date(baseMs)
    endsAt = new Date(baseMs + spec.durationDays * DAY_MS)
  } else {
    startsAt = now
    endsAt = new Date(now.getTime() + spec.durationDays * DAY_MS)
  }

  const shouldEnterProvisioning =
    pass.lastGrantSequence === 0 || pass.provisioningState !== 'ready'
  const nextProvisioningState = shouldEnterProvisioning ? 'provisioning' : 'ready'
  const nextPrincipalPreparedAt = pass.principalPreparedAt ?? now

  await tx.mediaPass.update({
    where: { id: pass.id },
    data: {
      lastGrantSequence: seq,
      principalPreparedAt: nextPrincipalPreparedAt,
      ...(shouldEnterProvisioning
        ? {
            provisioningState: 'provisioning',
            provisioningStartedAt: pass.provisioningStartedAt ?? now,
            provisioningErrorCode: null,
            delayNotifiedAt: null,
            adminAlertedAt: null,
            terminalAlertedAt: null,
          }
        : {}),
    },
  })

  const grant = await tx.mediaEntitlementGrant.create({
    data: {
      passId: pass.id,
      orderId: input.orderId,
      operationKey: input.operationKey,
      kind: spec.kind,
      skuSnapshot: spec.sku,
      policyVersionSnapshot: 1,
      durationDays: spec.durationDays,
      quotaBytes: spec.quotaBytes,
      effectiveAt: now,
      startsAt,
      endsAt,
      grantSequence: seq,
      status: 'active',
      source: 'order',
    },
  })

  const { pass: updated } = await recalculateAndEnqueuePolicyInTx(
    tx,
    {
      ...pass,
      lastGrantSequence: seq,
      provisioningState: nextProvisioningState,
      principalPreparedAt: nextPrincipalPreparedAt,
    },
    spec.kind === 'quota' ? 'quota_granted' : pass.expiresAt ? 'renewed' : 'activated',
    now,
    // Fresh pass renewal clears stale manual grace extension so new grace tracks new expiresAt.
    spec.kind === 'pass_days' ? null : undefined,
  )

  return {
    pass: updated,
    grant,
    expiresAtOverride: spec.kind === 'quota' ? endsAt : updated.expiresAt,
  }
}

/**
 * Revoke a previously granted order inside an Order refund transaction,
 * acquiring locks in canonical order (advisory -> MediaPass) and recalculating
 * remaining active grants into a monotonic policy sync.
 */
export async function revokeMediaGrantForOrderInTx(
  tx: Tx,
  orderId: number,
  reason: string,
  now = new Date(),
): Promise<boolean> {
  const grant = await tx.mediaEntitlementGrant.findUnique({
    where: { orderId },
    include: { pass: { select: { userId: true } } },
  })
  if (!grant || grant.status === 'revoked') return false

  await lockUserGovernanceInTx(tx, grant.pass.userId)
  await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${grant.passId} FOR UPDATE`
  const pass = await tx.mediaPass.findUniqueOrThrow({ where: { id: grant.passId } })

  // Re-check status after locking pass to keep concurrent revocations idempotent.
  const freshGrant = await tx.mediaEntitlementGrant.findUnique({ where: { id: grant.id } })
  if (!freshGrant || freshGrant.status === 'revoked') return false

  await tx.mediaEntitlementGrant.update({
    where: { id: grant.id },
    data: { status: 'revoked', revokedAt: now, revocationReason: reason },
  })

  await recalculateAndEnqueuePolicyInTx(tx, pass, `revoked:${reason}`, now)
  return true
}

/**
 * Synchronize MoNexus account ban / unban / expired-ban into MediaPass Outbox.
 * Always locks user governance before checking/locking MediaPass so concurrent
 * first-time provisioning cannot be missed.
 */
export async function syncAccountGovernanceInTx(
  tx: Tx,
  userId: number,
  reason: string,
  now = new Date(),
): Promise<boolean> {
  await lockUserGovernanceInTx(tx, userId)
  const existing = await tx.mediaPass.findUnique({ where: { userId }, select: { id: true } })
  if (!existing) return false
  await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${existing.id} FOR UPDATE`
  const pass = await tx.mediaPass.findUniqueOrThrow({ where: { id: existing.id } })
  await recalculateAndEnqueuePolicyInTx(tx, pass, reason, now)
  return true
}

/**
 * Idempotent legacy migration grant (e.g. 30-day transition pass for u_moyuan / qiuqiuren).
 * Enforces subject & parameter consistency on duplicate operationKey.
 */
export async function grantLegacyPassInTx(
  tx: Tx,
  input: {
    userId: number
    durationDays: number
    baseQuotaBytes?: bigint
    operationKey: string
  },
  now = new Date(),
): Promise<{ pass: MediaPass; grant: MediaEntitlementGrant; created: boolean }> {
  const pass = await ensureAndLockMediaPassInTx(tx, input.userId)
  const existing = await tx.mediaEntitlementGrant.findUnique({
    where: { operationKey: input.operationKey },
  })
  if (existing) {
    if (
      existing.passId !== pass.id ||
      existing.kind !== 'legacy_grant' ||
      existing.durationDays !== input.durationDays
    ) {
      throw conflict('迁移幂等键已用于其他用户或不同参数')
    }
    return { pass, grant: existing, created: false }
  }

  const baseQuotaBytes = input.baseQuotaBytes ?? pass.baseQuotaBytes
  const seq = pass.lastGrantSequence + 1
  const startMs = pass.expiresAt && pass.expiresAt.getTime() > now.getTime()
    ? pass.expiresAt.getTime()
    : now.getTime()
  const startsAt = new Date(startMs)
  const endsAt = new Date(startMs + input.durationDays * DAY_MS)

  await tx.mediaPass.update({
    where: { id: pass.id },
    data: {
      baseQuotaBytes,
      lastGrantSequence: seq,
      provisioningState: 'ready',
      principalPreparedAt: pass.principalPreparedAt ?? now,
      readyAt: pass.readyAt ?? now,
      provisioningErrorCode: null,
    },
  })

  const grant = await tx.mediaEntitlementGrant.create({
    data: {
      passId: pass.id,
      orderId: null,
      operationKey: input.operationKey,
      kind: 'legacy_grant',
      skuSnapshot: `legacy_migration_${input.durationDays}d`,
      policyVersionSnapshot: 1,
      durationDays: input.durationDays,
      quotaBytes: 0n,
      effectiveAt: now,
      startsAt,
      endsAt,
      grantSequence: seq,
      status: 'active',
      source: 'legacy_migration',
    },
  })

  const { pass: updated } = await recalculateAndEnqueuePolicyInTx(
    tx,
    { ...pass, baseQuotaBytes, lastGrantSequence: seq },
    'legacy_migration',
    now,
    null,
  )
  return { pass: updated, grant, created: true }
}

/**
 * Admin-only grace deferral (7 or 14 days). Extends `manualGraceUntil` ONLY;
 * never restores `expiresAt` or Emby login access.
 */
export async function deferPurgeGraceInTx(
  tx: Tx,
  userId: number,
  extraDays: number,
  now = new Date(),
): Promise<MediaPass> {
  if (![7, 14].includes(extraDays)) throw badRequest('延期天数仅支持 7 或 14 天')
  await lockUserGovernanceInTx(tx, userId)
  const existing = await tx.mediaPass.findUnique({ where: { userId }, select: { id: true } })
  if (!existing) throw notFound('未找到该用户的媒体通行证')
  await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${existing.id} FOR UPDATE`
  const pass = await tx.mediaPass.findUniqueOrThrow({ where: { id: existing.id } })
  if (!['grace_expired', 'pending_purge'].includes(pass.lifecycleState)) {
    throw conflict('仅已到期宽限期或待清理状态的通行证可延期保留')
  }
  const baseMs = pass.graceUntil && pass.graceUntil.getTime() > now.getTime()
    ? pass.graceUntil.getTime()
    : now.getTime()
  const nextManualGraceUntil = new Date(baseMs + extraDays * DAY_MS)
  const { pass: updated } = await recalculateAndEnqueuePolicyInTx(
    tx,
    pass,
    `admin_grace_defer_${extraDays}d`,
    now,
    nextManualGraceUntil,
  )
  return updated
}

/**
 * Force-reconcile a user's MediaPass policy and enqueue a monotonic policy_sync
 * strictly above both local policyVersion and an optional remote floor (used
 * for governance drift recovery and post-backup-restore version alignment).
 */
export async function forceReconcileMediaPassInTx(
  tx: Tx,
  userId: number,
  reason: string,
  now = new Date(),
  policyVersionFloor?: number,
): Promise<MediaPass | null> {
  await lockUserGovernanceInTx(tx, userId)
  const existing = await tx.mediaPass.findUnique({ where: { userId }, select: { id: true } })
  if (!existing) return null
  await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${existing.id} FOR UPDATE`
  const pass = await tx.mediaPass.findUniqueOrThrow({ where: { id: existing.id } })
  const { pass: updated } = await recalculateAndEnqueuePolicyInTx(
    tx,
    pass,
    reason,
    now,
    undefined,
    policyVersionFloor,
  )
  return updated
}
