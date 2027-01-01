import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { TrafficResetIntent, XboardTrafficResetOperation } from '@prisma/client'
import { config } from '../../config/index.js'
import { callFakaV2Capabilities } from '../../lib/fakaBridge/accountV2.js'
import { callResetPreview } from '../../lib/fakaBridge/resetV2.js'
import { HttpError, notFound } from '../../lib/httpError.js'
import { fakaClientId, pinFakaSnapshot } from '../../lib/runtimeSettings/fakaBridge.js'
import { prisma } from '../../lib/prisma.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { accountSettings, requireInstance } from '../xboardAccounts/settings.js'
import {
  NEWYEAR_2027_BENEFIT_CODE,
  NEWYEAR_2027_EXPIRES_AT,
  NEWYEAR_2027_PLAN_ID,
  refreshGrantByIdInTx,
  type Tx,
} from './benefits.js'
import { ineligible, requireWebNewYearResetCapabilities, resetUnavailable } from './intents.js'

const WEB_CHANNEL = 'web' as const
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled'])

export type WebNewYearResetState =
  | 'disabled'
  | 'not_eligible'
  | 'consumed'
  | 'in_progress'
  | 'expired'
  | 'revoked'
  | 'subscription_expired'
  | 'zero_usage'
  | 'subscription_changed'
  | 'ready'
  | 'service_unavailable'

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function keyId(secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 16)
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!local || !domain) return '***'
  const head = local.slice(0, Math.min(2, local.length))
  return `${head}***@${domain}`
}

function webConfirmationToken(intent: Pick<TrafficResetIntent, 'id' | 'userId' | 'accountLinkId' | 'expiresAt' | 'keyId'>): string {
  const secret = [config.trafficReset.confirmSecret, config.trafficReset.previousConfirmSecret]
    .find(key => key && keyId(key) === intent.keyId)
  if (!secret) throw resetUnavailable()
  return createHmac('sha256', secret)
    .update(JSON.stringify([NEWYEAR_2027_BENEFIT_CODE, WEB_CHANNEL, intent.id, intent.userId, intent.accountLinkId, intent.expiresAt.toISOString()]))
    .digest('hex')
    .slice(0, 32)
}

function isBenefitExpired(expiresAt: Date | null, nowMs: number = Date.now()): boolean {
  const cutoff = expiresAt ?? NEWYEAR_2027_EXPIRES_AT
  return nowMs >= cutoff.getTime()
}

function isPlan4SubscriptionActive(snapshot: { plan_id: string | null; expired_at: string | null }, nowSec: bigint): boolean {
  if (snapshot.plan_id !== NEWYEAR_2027_PLAN_ID) return false
  if (snapshot.expired_at === null) return false
  try {
    return BigInt(snapshot.expired_at) > nowSec
  } catch {
    return false
  }
}

function operationDto(op: XboardTrafficResetOperation) {
  return {
    operationId: op.id,
    status: op.status,
    errorCode: op.errorCode,
    completedAt: op.completedAt?.toISOString() ?? null,
    createdAt: op.createdAt.toISOString(),
  }
}

function webIntentDto(intent: TrafficResetIntent) {
  return {
    intentId: intent.id,
    accountLinkId: intent.accountLinkId,
    confirmationToken: webConfirmationToken(intent),
    expiresAt: intent.expiresAt.toISOString(),
    expired: intent.expiresAt.getTime() <= Date.now(),
    consumes: 1 as const,
  }
}

async function assertWebUserEligible(tx: Tx, userId: number) {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, status: true } })
  if (!user || user.status !== 'active' || await isAccountBanned(userId, tx)) {
    throw ineligible()
  }
}

async function lockWebUser(tx: Tx, userId: number) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
  await assertWebUserEligible(tx, userId)
}

export async function getWebNewYearResetStatus(userId: number) {
  if (!config.trafficReset.newyear2027WebEnabled) {
    return {
      enabled: false,
      eligible: false,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'disabled' as WebNewYearResetState,
      grant: null,
      account: null,
      subscription: null,
      latestOperation: null,
    }
  }

  const existingGrant = await prisma.trafficResetBenefitGrant.findUnique({
    where: { userId_benefitCode: { userId, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
  })
  if (!existingGrant || existingGrant.channel !== WEB_CHANNEL || !existingGrant.targetAccountLinkId) {
    return {
      enabled: true,
      eligible: false,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'not_eligible' as WebNewYearResetState,
      grant: null,
      account: null,
      subscription: null,
      latestOperation: null,
    }
  }

  const refreshed = await prisma.$transaction(tx => refreshGrantByIdInTx(tx, existingGrant.id))
  const grant = refreshed ?? existingGrant
  const [link, latestOp] = await Promise.all([
    prisma.xboardAccountLink.findFirst({
      where: { id: grant.targetAccountLinkId!, userId },
    }),
    prisma.xboardTrafficResetOperation.findFirst({
      where: {
        userId,
        benefitGrantId: grant.id,
        channel: WEB_CHANNEL,
        benefitCodeSnapshot: NEWYEAR_2027_BENEFIT_CODE,
      },
      orderBy: { createdAt: 'desc' },
    }),
  ])

  const nowMs = Date.now()
  const expiresAt = grant.expiresAt ?? NEWYEAR_2027_EXPIRES_AT
  const expired = isBenefitExpired(expiresAt, nowMs)
  const available = grant.status === 'active' && !expired
    ? Math.max(0, grant.granted - grant.reserved - grant.consumed)
    : 0

  const grantDto = {
    benefitCode: NEWYEAR_2027_BENEFIT_CODE,
    granted: grant.granted,
    reserved: grant.reserved,
    consumed: grant.consumed,
    available,
    status: grant.status,
    expiresAt: expiresAt.toISOString(),
    expired,
  }
  const accountDto = link
    ? { id: link.id, maskedEmail: maskEmail(link.currentEmail), status: link.status }
    : null
  const latestOpDto = latestOp ? operationDto(latestOp) : null

  if (grant.consumed >= grant.granted) {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'consumed' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  if (latestOp && !TERMINAL_STATUSES.has(latestOp.status)) {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'in_progress' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  if (grant.status !== 'active') {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'revoked' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  if (expired) {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'expired' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  if (!link || link.status !== 'active') {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'service_unavailable' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  let previewRes: Awaited<ReturnType<typeof callResetPreview>>
  try {
    await requireInstance()
    previewRes = await callResetPreview(link.xboardUserId)
  } catch {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'service_unavailable' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  if (!previewRes.ok) {
    return {
      enabled: true,
      eligible: true,
      campaignCode: NEWYEAR_2027_BENEFIT_CODE,
      state: 'service_unavailable' as WebNewYearResetState,
      grant: grantDto,
      account: accountDto,
      subscription: null,
      latestOperation: latestOpDto,
    }
  }

  const preview = previewRes.body.preview
  const snap = preview.snapshot
  const usedBytes = (BigInt(snap.u) + BigInt(snap.d)).toString()
  const totalBytes = snap.transfer_enable
  const nowSec = BigInt(Math.floor(nowMs / 1000))
  const planActive = isPlan4SubscriptionActive(snap, nowSec)

  const subscriptionDto = {
    planId: snap.plan_id,
    planName: snap.plan_id === NEWYEAR_2027_PLAN_ID ? '🐔 战斗老母鸡套餐' : null,
    active: planActive,
    usedBytes,
    totalBytes,
    uploadBytes: snap.u,
    downloadBytes: snap.d,
    expiresAtUnix: snap.expired_at ? Number(snap.expired_at) : null,
    nextResetAtUnix: snap.next_reset_at ? Number(snap.next_reset_at) : null,
    blockReason: preview.block_reason,
  }

  let state: WebNewYearResetState
  if (!planActive) {
    state = 'subscription_expired'
  } else if (preview.block_reason === 'SUBSCRIPTION_CHANGED') {
    state = 'subscription_changed'
  } else if (BigInt(snap.u) === 0n && BigInt(snap.d) === 0n) {
    state = 'zero_usage'
  } else if (preview.eligible && available > 0) {
    state = 'ready'
  } else {
    state = 'subscription_expired'
  }

  return {
    enabled: true,
    eligible: true,
    campaignCode: NEWYEAR_2027_BENEFIT_CODE,
    state,
    grant: grantDto,
    account: accountDto,
    subscription: subscriptionDto,
    latestOperation: latestOpDto,
  }
}

export async function createWebNewYearResetIntent(userId: number, input: { requestId: string }) {
  const settings = await requireInstance()
  const known = await prisma.trafficResetIntent.findUnique({
    where: { userId_requestId: { userId, requestId: input.requestId } },
  })
  if (known) {
    if (known.channel !== WEB_CHANNEL || known.benefitCode !== NEWYEAR_2027_BENEFIT_CODE || known.chatBindingId !== null) {
      throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '该请求编号已用于其他渠道或目标')
    }
    await prisma.$transaction(async tx => {
      await assertWebUserEligible(tx, userId)
      const link = await tx.xboardAccountLink.findFirst({ where: { id: known.accountLinkId, userId, instanceId: settings.instanceId } })
      if (!link || link.status !== 'active') throw ineligible()
    })
    return webIntentDto(known)
  }

  if (!config.trafficReset.newyear2027WebEnabled || !config.trafficReset.confirmSecret) {
    throw resetUnavailable()
  }

  const grantRow = await prisma.trafficResetBenefitGrant.findUnique({
    where: { userId_benefitCode: { userId, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
  })
  if (!grantRow || grantRow.channel !== WEB_CHANNEL || !grantRow.targetAccountLinkId) {
    throw ineligible()
  }
  if (isBenefitExpired(grantRow.expiresAt)) {
    throw new HttpError(409, 'TRAFFIC_RESET_BENEFIT_EXPIRED', '本次新年免费流量重置权益已过期')
  }

  const link = await prisma.xboardAccountLink.findFirst({
    where: { id: grantRow.targetAccountLinkId, userId, instanceId: settings.instanceId },
  })
  if (!link || link.status !== 'active') throw ineligible()

  await requireWebNewYearResetCapabilities()
  const preview = await callResetPreview(link.xboardUserId)
  if (!preview.ok) throw resetUnavailable()
  const p = preview.body.preview
  const nowSec = BigInt(Math.floor(Date.now() / 1000))
  if (!p.eligible || !isPlan4SubscriptionActive(p.snapshot, nowSec) || (BigInt(p.snapshot.u) === 0n && BigInt(p.snapshot.d) === 0n)) {
    throw ineligible()
  }

  return prisma.$transaction(async tx => {
    await lockWebUser(tx, userId)
    const grant = await refreshGrantByIdInTx(tx, grantRow.id)
    const existing = await tx.trafficResetIntent.findUnique({ where: { userId_requestId: { userId, requestId: input.requestId } } })
    if (existing) {
      if (existing.channel !== WEB_CHANNEL || existing.benefitCode !== NEWYEAR_2027_BENEFIT_CODE || existing.chatBindingId !== null) {
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '该请求编号已用于其他渠道或目标')
      }
      return webIntentDto(existing)
    }
    if (!grant || grant.channel !== WEB_CHANNEL || grant.benefitCode !== NEWYEAR_2027_BENEFIT_CODE || grant.status !== 'active') {
      throw ineligible()
    }
    if (isBenefitExpired(grant.expiresAt)) {
      throw new HttpError(409, 'TRAFFIC_RESET_BENEFIT_EXPIRED', '本次新年免费流量重置权益已过期')
    }
    if (grant.reserved + grant.consumed >= grant.granted) throw ineligible()
    const currentLink = await tx.xboardAccountLink.findFirst({
      where: { id: grant.targetAccountLinkId!, userId, instanceId: settings.instanceId },
    })
    if (!currentLink || currentLink.status !== 'active' || currentLink.xboardUserId !== link.xboardUserId) {
      throw ineligible()
    }
    const secret = config.trafficReset.confirmSecret!
    const id = randomUUID()
    const expiresAt = new Date(Date.now() + 120_000)
    const base = {
      id,
      userId,
      channel: WEB_CHANNEL,
      benefitCode: NEWYEAR_2027_BENEFIT_CODE,
      chatBindingId: null,
      accountLinkId: currentLink.id,
      expiresAt,
      keyId: keyId(secret),
    }
    const token = webConfirmationToken(base)
    const intent = await tx.trafficResetIntent.create({
      data: {
        ...base,
        benefitGrantId: grant.id,
        instanceIdSnapshot: settings.instanceId,
        tokenHash: digest(token),
        expectedPlanId: NEWYEAR_2027_PLAN_ID,
        expectedFingerprint: p.fingerprint,
        requestId: input.requestId,
        requestedAccountLinkId: currentLink.id,
        requestHash: digest([NEWYEAR_2027_BENEFIT_CODE, WEB_CHANNEL, currentLink.id, 'web-reset-intent']),
      },
    })
    return webIntentDto(intent)
  })
}

export async function confirmWebNewYearReset(
  userId: number,
  input: { intentId: string; confirmationToken: string; requestId: string },
) {
  const settings = await requireInstance()
  const observed = await prisma.trafficResetIntent.findFirst({
    where: { id: input.intentId, userId, channel: WEB_CHANNEL, benefitCode: NEWYEAR_2027_BENEFIT_CODE },
  })
  if (!observed) throw notFound()
  const requestHash = digest([NEWYEAR_2027_BENEFIT_CODE, WEB_CHANNEL, input.intentId, 'web-confirm-reset'])

  const result = await prisma.$transaction(async tx => {
    await lockWebUser(tx, userId)
    const grant = await refreshGrantByIdInTx(tx, observed.benefitGrantId)
    if (!grant || grant.id !== observed.benefitGrantId || grant.channel !== WEB_CHANNEL || grant.benefitCode !== NEWYEAR_2027_BENEFIT_CODE) {
      throw ineligible()
    }
    await tx.$queryRaw`SELECT "id" FROM "TrafficResetIntent" WHERE "id" = ${input.intentId}::uuid FOR UPDATE`
    const intent = await tx.trafficResetIntent.findUniqueOrThrow({ where: { id: input.intentId } })
    if (intent.channel !== WEB_CHANNEL || intent.benefitCode !== NEWYEAR_2027_BENEFIT_CODE
      || intent.chatBindingId !== null || intent.instanceIdSnapshot !== settings.instanceId) {
      throw ineligible()
    }

    const alias = await tx.trafficResetConfirmationRequest.findUnique({
      where: { userId_requestId: { userId, requestId: input.requestId } },
    })
    if (alias && alias.requestHash !== requestHash) {
      throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '请求编号已用于其他重置')
    }
    const reused = alias
      ? await tx.xboardTrafficResetOperation.findUniqueOrThrow({ where: { id: alias.operationId } })
      : await tx.xboardTrafficResetOperation.findUnique({ where: { userId_requestId: { userId, requestId: input.requestId } } })
    if (reused && (reused.intentId !== intent.id || reused.requestHash !== requestHash)) {
      throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '请求编号已用于其他重置')
    }
    const existing = reused ?? await tx.xboardTrafficResetOperation.findUnique({ where: { intentId: intent.id } })
    if (existing) {
      if (existing.intentId !== intent.id || existing.requestHash !== requestHash) {
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '请求编号已用于其他重置')
      }
      if (!alias) {
        await tx.trafficResetConfirmationRequest.create({
          data: { userId, requestId: input.requestId, requestHash, operationId: existing.id },
        })
      }
      return { operationId: existing.id, status: existing.status, replayed: true }
    }

    if (!config.trafficReset.newyear2027WebEnabled || !config.trafficReset.confirmSecret) {
      throw resetUnavailable()
    }
    if (isBenefitExpired(grant.expiresAt)) {
      throw new HttpError(409, 'TRAFFIC_RESET_BENEFIT_EXPIRED', '本次新年免费流量重置权益已过期')
    }
    if (intent.expiresAt.getTime() <= Date.now()) {
      throw new HttpError(409, 'TRAFFIC_RESET_INTENT_EXPIRED', '确认已过期，请重新发起')
    }
    if (intent.failedAttempts >= 5) return { invalid: true as const }
    const actual = Buffer.from(digest(input.confirmationToken))
    const expected = Buffer.from(intent.tokenHash)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      await tx.trafficResetIntent.update({ where: { id: intent.id }, data: { failedAttempts: { increment: 1 } } })
      return { invalid: true as const }
    }
    if (grant.status !== 'active' || grant.reserved + grant.consumed >= grant.granted) throw ineligible()
    if (grant.targetAccountLinkId !== intent.accountLinkId) throw ineligible()

    const link = await tx.xboardAccountLink.findFirst({
      where: { id: intent.accountLinkId, userId, instanceId: settings.instanceId },
    })
    if (!link || link.status !== 'active') throw ineligible()

    await tx.trafficResetBenefitGrant.update({
      where: { id: grant.id },
      data: { reserved: { increment: 1 }, version: { increment: 1 } },
    })
    const configRevisionId = await pinFakaSnapshot(tx)
    const op = await tx.xboardTrafficResetOperation.create({
      data: {
        configRevisionId,
        id: randomUUID(),
        userId,
        channel: WEB_CHANNEL,
        intentId: intent.id,
        benefitGrantId: grant.id,
        accountLinkId: link.id,
        instanceIdSnapshot: settings.instanceId,
        originSnapshot: accountSettings().origin,
        clientIdSnapshot: fakaClientId(),
        xboardUserIdSnapshot: link.xboardUserId,
        benefitCodeSnapshot: NEWYEAR_2027_BENEFIT_CODE,
        sourceOrderId: grant.sourceOrderId,
        expectedPlanId: intent.expectedPlanId,
        expectedFingerprint: intent.expectedFingerprint,
        requestId: input.requestId,
        requestHash,
      },
    })
    await tx.trafficResetConfirmationRequest.create({
      data: { userId, requestId: input.requestId, requestHash, operationId: op.id },
    })
    return { operationId: op.id, status: op.status, replayed: false }
  })

  if ('invalid' in result) {
    throw new HttpError(400, 'TRAFFIC_RESET_CONFIRMATION_INVALID', '确认凭证无效或尝试次数过多')
  }
  return result
}

export async function getWebNewYearResetOperation(userId: number, operationId: string) {
  const op = await prisma.xboardTrafficResetOperation.findFirst({
    where: {
      id: operationId,
      userId,
      channel: WEB_CHANNEL,
      benefitCodeSnapshot: NEWYEAR_2027_BENEFIT_CODE,
    },
  })
  if (!op) throw notFound()
  return operationDto(op)
}

export async function getWebNewYearResetIntentStatus(userId: number, intentId: string) {
  const intent = await prisma.trafficResetIntent.findFirst({
    where: {
      id: intentId,
      userId,
      channel: WEB_CHANNEL,
      benefitCode: NEWYEAR_2027_BENEFIT_CODE,
    },
    select: { id: true },
  })
  if (!intent) throw notFound()
  const op = await prisma.xboardTrafficResetOperation.findUnique({
    where: { intentId },
  })
  const operation = op && op.channel === WEB_CHANNEL && op.benefitCodeSnapshot === NEWYEAR_2027_BENEFIT_CODE
    ? operationDto(op)
    : null
  return { intentId: intent.id, operation }
}
