import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import * as bridge from '../lib/fakaBridge/accountV2.js'
import * as remote from '../lib/fakaBridge/resetV2.js'
import { getFestival2027State, resolveFestival2027Phase } from '../lib/festival2027.js'
import * as mailerModule from '../lib/mailer/index.js'
import * as mailRuntimeModule from '../lib/mailer/runtimeConfig.js'
import type { MailMessage } from '../lib/mailer/types.js'
import { prisma } from '../lib/prisma.js'
import { transitionOrderStatus } from '../modules/orders/fulfillment.js'
import {
  BENEFIT_CODE,
  benefitSummary,
  grantForOrderInTx,
  NEWYEAR_2027_BENEFIT_CODE,
  NEWYEAR_2027_EXPIRES_AT,
  NEWYEAR_2027_PRODUCT_ID,
} from '../modules/trafficReset/benefits.js'
import {
  dispatchNewYear2027GrantMails,
  FROZEN_NEWYEAR_2027_XBOARD_IDS,
  grantNewYear2027Snapshot,
} from '../modules/trafficReset/grantMail.js'
import { confirmReset, createIntent, resetIntentStatus, resetStatus } from '../modules/trafficReset/intents.js'
import {
  confirmWebNewYearReset,
  createWebNewYearResetIntent,
  getWebNewYearResetIntentStatus,
  getWebNewYearResetOperation,
  getWebNewYearResetStatus,
} from '../modules/trafficReset/webNewYear.js'
import { processResetOperation } from '../modules/trafficReset/worker.js'
import { parseGrantCliArgs } from '../scripts/grantNewYear2027TrafficReset.js'
import { getActiveNetworkNodeCategoryId } from './catalogFixture.js'
import { enableAccountTests, instanceId } from './xboardAccountFixture.js'

let restore: () => void
let oldTrafficReset: typeof config.trafficReset
const fingerprint = 'b'.repeat(64)
const TEST_CAMPAIGN_NOW = new Date('2027-01-15T12:00:00+08:00')
const futureExpiredAt = String(Math.floor(TEST_CAMPAIGN_NOW.getTime() / 1000) + 30 * 86400)
const pastExpiredAt = String(Math.floor(TEST_CAMPAIGN_NOW.getTime() / 1000) - 3600)
const nextResetAt = String(Math.floor(TEST_CAMPAIGN_NOW.getTime() / 1000) + 25 * 86400)

const envelope = () => ({
  success: true as const,
  protocol_version: 2 as const,
  request_id: randomUUID(),
  queried_at: new Date().toISOString(),
})

let previewByUser: Map<string, {
  plan_id: string | null
  transfer_enable: string
  expired_at: string | null
  last_reset_at: string | null
  reset_count: string
  next_reset_at: string | null
  u: string
  d: string
  eligible?: boolean
  block_reason?: 'SUBSCRIPTION_INELIGIBLE' | 'SUBSCRIPTION_CHANGED' | 'NOTHING_TO_RESET' | 'ACCOUNT_NOT_FOUND' | 'BENEFIT_ALREADY_CONSUMED' | 'BENEFIT_EXPIRED' | 'CANCELLED' | null
}>
let onPreviewHook: ((userId: string) => Promise<void>) | null
let remoteRows: Map<string, remote.ResetResult>
let dispatchedBenefitCodes: string[]
let sendMailSpy: ReturnType<typeof vi.fn<(msg: MailMessage) => Promise<void>>>
let supportsWebNewYearCap: boolean
let mailRuntimeKind: 'smtp' | 'console'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(TEST_CAMPAIGN_NOW)
  restore = enableAccountTests()
  oldTrafficReset = { ...config.trafficReset }
  supportsWebNewYearCap = true
  mailRuntimeKind = 'smtp'
  onPreviewHook = null
  Object.assign(config.trafficReset, {
    grantsEnabled: true,
    requestsEnabled: true,
    dispatchEnabled: true,
    newyear2027WebEnabled: true,
    newyear2027DispatchEnabled: true,
    newyear2027MailEnabled: true,
    confirmSecret: 'test-only-confirmation-secret-32-characters!',
    previousConfirmSecret: undefined,
  })
  const caps = vi.mocked(bridge.callFakaV2Capabilities).getMockImplementation()!
  vi.mocked(bridge.callFakaV2Capabilities).mockImplementation(async () => {
    const result = await caps()
    if (!result.ok) return result
    const nextCaps = {
      ...result.body.capabilities,
      reset_idempotency: true,
      reset_status: true,
      cancel_tombstone: true,
    }
    delete (nextCaps as Record<string, unknown>).reset_newyear_2027_web
    if (supportsWebNewYearCap) nextCaps.reset_newyear_2027_web = true
    return {
      ...result,
      body: {
        ...result.body,
        capabilities: nextCaps,
      },
    }
  })

  previewByUser = new Map()
  vi.spyOn(remote, 'callResetPreview').mockImplementation(async (user_id) => {
    if (onPreviewHook) await onPreviewHook(user_id)
    const snap = previewByUser.get(user_id) ?? {
      plan_id: '4',
      transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: futureExpiredAt,
      last_reset_at: null,
      reset_count: '2',
      next_reset_at: nextResetAt,
      u: '104857600',
      d: '209715200',
    }
    const zero = BigInt(snap.u) === 0n && BigInt(snap.d) === 0n
    const expired = snap.expired_at !== null && BigInt(snap.expired_at) <= BigInt(Math.floor(Date.now() / 1000))
    const block_reason = snap.block_reason !== undefined
      ? snap.block_reason
      : expired ? 'SUBSCRIPTION_INELIGIBLE' : zero ? 'NOTHING_TO_RESET' : null
    const eligible = snap.eligible !== undefined ? snap.eligible : block_reason === null
    return {
      ok: true,
      httpStatus: 200,
      body: {
        ...envelope(),
        preview: {
          user_id,
          plan_id: snap.plan_id,
          fingerprint,
          eligible,
          block_reason,
          snapshot: {
            plan_id: snap.plan_id,
            transfer_enable: snap.transfer_enable,
            expired_at: snap.expired_at,
            last_reset_at: snap.last_reset_at,
            reset_count: snap.reset_count,
            next_reset_at: snap.next_reset_at,
            u: snap.u,
            d: snap.d,
          },
        },
      },
    }
  })

  remoteRows = new Map()
  dispatchedBenefitCodes = []
  vi.spyOn(remote, 'callTrafficReset').mockImplementation(async (action, payload) => {
    const previous = remoteRows.get(payload.operation_id)
    if (previous) return { ok: true, httpStatus: 200, body: { ...envelope(), operation: previous } }
    const base: remote.ResetResult = {
      operation_id: payload.operation_id,
      payload_hash: remote.resetPayloadHash(payload),
      status: 'not_found',
      error_code: null,
      before: null,
      after: null,
      completed_at: null,
    }
    if (action === 'traffic-reset-status') return { ok: true, httpStatus: 200, body: { ...envelope(), operation: base } }
    if (action === 'traffic-reset-cancel') {
      const cancelled: remote.ResetResult = { ...base, status: 'cancelled', error_code: 'CANCELLED', completed_at: new Date().toISOString() }
      remoteRows.set(payload.operation_id, cancelled)
      return { ok: true, httpStatus: 200, body: { ...envelope(), operation: cancelled } }
    }
    dispatchedBenefitCodes.push(payload.benefit_code)
    const snap = {
      plan_id: '4',
      transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: futureExpiredAt,
      last_reset_at: null,
      reset_count: '2',
      next_reset_at: nextResetAt,
      u: '104857600',
      d: '209715200',
    }
    const succeeded: remote.ResetResult = {
      ...base,
      status: 'succeeded',
      before: snap,
      after: { ...snap, u: '0', d: '0', reset_count: '3' },
      completed_at: new Date().toISOString(),
    }
    remoteRows.set(payload.operation_id, succeeded)
    return { ok: true, httpStatus: 200, body: { ...envelope(), operation: succeeded } }
  })

  vi.spyOn(mailRuntimeModule, 'getMailRuntimeConfig').mockImplementation(async () => (
    mailRuntimeKind === 'smtp'
      ? {
          mailer: {
            kind: 'smtp' as const,
            host: 'smtp.example.test',
            port: 587,
            secure: false,
            from: 'MoNexus <noreply@example.test>',
            displayFrom: 'noreply@example.test',
            user: 'noreply@example.test',
            pass: 'test-only-smtp-pass',
          },
          source: 'environment' as const,
          version: 0,
        }
      : {
          mailer: { kind: 'console' as const },
          source: 'environment' as const,
          version: 0,
        }
  ))
  sendMailSpy = vi.fn<(msg: MailMessage) => Promise<void>>().mockResolvedValue(undefined)
  vi.spyOn(mailerModule, 'getMailer').mockResolvedValue({ send: sendMailSpy })
})

afterEach(() => {
  vi.useRealTimers()
  Object.assign(config.trafficReset, oldTrafficReset)
  restore()
})

async function ensureCampaignProduct3() {
  const categoryId = await getActiveNetworkNodeCategoryId()
  return prisma.product.upsert({
    where: { id: NEWYEAR_2027_PRODUCT_ID },
    create: { id: NEWYEAR_2027_PRODUCT_ID, name: '🐔 战斗老母鸡套餐', price: 1000, type: '网络节点', categoryId },
    update: {},
  })
}

async function createLinkedPlan4User(xboardUserId: string, existingUserId?: number, productIdOverride?: number) {
  const product = productIdOverride !== undefined
    ? await prisma.product.create({
        data: { id: productIdOverride, name: `Other product ${productIdOverride}`, price: 100, type: '网络节点', categoryId: await getActiveNetworkNodeCategoryId() },
      })
    : await ensureCampaignProduct3()
  const user = existingUserId
    ? await prisma.user.findUniqueOrThrow({ where: { id: existingUserId } })
    : await prisma.user.create({
        data: { email: `${randomUUID()}@site.test`, password: 'unused', emailVerified: new Date('2026-10-01T00:00:00Z') },
      })
  const email = `panel-${user.id}-${xboardUserId}@example.com`
  await prisma.fakaProvisionEmailProof.upsert({
    where: { userId_email: { userId: user.id, email } },
    create: { userId: user.id, email, verifiedAt: new Date('2026-10-01T00:00:00Z'), proofExpiresAt: null },
    update: {},
  })
  const order = await prisma.order.create({
    data: { userId: user.id, productId: product.id, price: 1000, status: 'delivered', createdAt: new Date('2026-11-01T00:00:00Z') },
  })
  const no = `MN-${order.id}`
  const task = await prisma.fakaBridgeTask.create({
    data: {
      orderId: order.id, status: 'succeeded', completedAt: new Date('2026-11-01T00:05:00Z'),
      requestOrderNo: no, xboardTradeNo: `TRADE-${no}`, emailSnapshot: email, skuSnapshot: 'plan4-monthly',
    },
  })
  await prisma.deliveryRecord.create({
    data: { orderId: order.id, userId: user.id, productId: product.id, deliveredAt: new Date('2026-11-01T00:05:00Z') },
  })
  await prisma.xboardInstance.upsert({
    where: { id: instanceId },
    create: { id: instanceId, origin: 'https://xboard.test' },
    update: {},
  })
  const link = await prisma.xboardAccountLink.create({
    data: {
      userId: user.id, instanceId, xboardUserId,
      currentEmail: email, emailSnapshot: email, sourceOrderId: order.id, sourceExternalOrderNo: no,
    },
  })
  await prisma.xboardAccountEvidence.create({
    data: {
      userId: user.id, sourceOrderId: order.id, accountLinkId: link.id,
      externalOrderNo: no, emailSnapshot: email, proofKind: 'email_proof', proofVerifiedAt: new Date('2026-10-01T00:00:00Z'),
    },
  })
  const binding = await prisma.chatBinding.upsert({
    where: { platform_userId: { platform: 'qq', userId: user.id } },
    create: { userId: user.id, platform: 'qq', platformId: String(100000 + user.id) },
    update: {},
  })
  return { user, product, order, task, email, link, actor: { userId: user.id, bindingId: binding.id, platformId: binding.platformId } }
}

describe('festival 2027 Shanghai boundaries & CLI allowlist guard', () => {
  it('switches cleanly at Asia/Shanghai boundaries: Yuandan -> Spring Prelude -> Spring Festival -> Off', () => {
    expect(resolveFestival2027Phase(new Date('2026-12-31T23:59:59+08:00')).phase).toBe('off')
    expect(resolveFestival2027Phase(new Date('2027-01-01T00:00:00+08:00')).phase).toBe('yuandan')
    expect(resolveFestival2027Phase(new Date('2027-01-03T23:59:59+08:00')).phase).toBe('yuandan')
    expect(resolveFestival2027Phase(new Date('2027-01-04T00:00:00+08:00')).phase).toBe('spring_prelude')
    expect(resolveFestival2027Phase(new Date('2027-02-05T23:59:59+08:00')).phase).toBe('spring_prelude')
    expect(resolveFestival2027Phase(new Date('2027-02-06T00:00:00+08:00')).phase).toBe('spring_festival')
    expect(resolveFestival2027Phase(new Date('2027-02-20T23:59:59+08:00')).phase).toBe('spring_festival')
    expect(resolveFestival2027Phase(new Date('2027-02-21T00:00:00+08:00')).phase).toBe('off')
    expect(getFestival2027State(false, new Date('2027-01-01T12:00:00+08:00')).phase).toBe('off')
    expect(getFestival2027State(true, new Date('2027-01-01T12:00:00+08:00')).phase).toBe('yuandan')
  })

  it('strictly parses CLI allowlist, supports = syntax, rejects #10, empty lists, duplicates, and unknown flags', () => {
    const frozen = parseGrantCliArgs(['--frozen-prod-snapshot', '--apply'])
    expect(frozen.allowedXboardUserIds).toEqual([...FROZEN_NEWYEAR_2027_XBOARD_IDS])
    expect(frozen.expectedCount).toBe(8)
    expect(frozen.apply).toBe(true)
    expect(frozen.sendMail).toBe(false)

    const eqSyntax = parseGrantCliArgs(['--apply', '--xboard-ids=3,4'])
    expect(eqSyntax.allowedXboardUserIds).toEqual(['3', '4'])
    expect(eqSyntax.expectedCount).toBe(2)

    expect(() => parseGrantCliArgs(['--apply'])).toThrow('ALLOWLIST_REQUIRED')
    expect(() => parseGrantCliArgs(['--apply', '--xboard-ids', '10'])).toThrow('ALLOWLIST_CONTAINS_FORBIDDEN_ID')
    expect(() => parseGrantCliArgs(['--apply', '--xboard-ids', ','])).toThrow('ALLOWLIST_INVALID_ID')
    expect(() => parseGrantCliArgs(['--apply', '--xboard-ids', '3,3'])).toThrow('ALLOWLIST_DUPLICATE_ID')
    expect(() => parseGrantCliArgs(['--apply', '--xboard-ids=3', '--unknown-flag'])).toThrow()
    expect(() => parseGrantCliArgs(['--dry-run', '--apply', '--xboard-ids=3'])).toThrow('CONFLICTING_DRY_RUN_FLAG')
  })
})

describe('2027 New Year web-only traffic reset & mail ledger', () => {
  it('enforces strict allowlist exact match, grants zero-usage active plan-4 holders, scopes mail to grantIds, and blocks ConsoleMailer', async () => {
    const zeroUsageUser = await createLinkedPlan4User('401')
    const expiredUser = await createLinkedPlan4User('402')
    const lifetimeNullExpiryUser = await createLinkedPlan4User('403')
    const otherPlanUser = await createLinkedPlan4User('404')
    const bannedRemoteUser = await createLinkedPlan4User('410')

    previewByUser.set('401', {
      plan_id: '4', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: futureExpiredAt, last_reset_at: null, reset_count: '20', next_reset_at: nextResetAt, u: '0', d: '0',
    })
    previewByUser.set('402', {
      plan_id: '4', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: pastExpiredAt, last_reset_at: null, reset_count: '2', next_reset_at: nextResetAt, u: '100', d: '100',
    })
    previewByUser.set('403', {
      plan_id: '4', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: null, last_reset_at: null, reset_count: '2', next_reset_at: null, u: '100', d: '100',
    })
    previewByUser.set('404', {
      plan_id: '5', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: futureExpiredAt, last_reset_at: null, reset_count: '2', next_reset_at: nextResetAt, u: '100', d: '100',
    })
    previewByUser.set('410', {
      plan_id: '4', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: futureExpiredAt, last_reset_at: null, reset_count: '2', next_reset_at: nextResetAt, u: '100', d: '100',
      eligible: false, block_reason: 'SUBSCRIPTION_INELIGIBLE',
    })

    const dry = await grantNewYear2027Snapshot({
      dryRun: true,
      allowedXboardUserIds: ['401', '402', '403', '404', '410'],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(dry.eligibleCount).toBe(1)
    expect(dry.candidates[0]).toMatchObject({ userId: zeroUsageUser.user.id, xboardUserId: '401', outcome: 'would_grant' })
    expect(dry.skipped.map(s => [s.xboardUserId, s.reason])).toEqual([
      ['402', 'SUBSCRIPTION_EXPIRED'],
      ['403', 'SUBSCRIPTION_EXPIRED'],
      ['404', 'PLAN_MISMATCH_5'],
      ['410', 'REMOTE_SUBSCRIPTION_INELIGIBLE'],
    ])
    expect(await prisma.trafficResetBenefitGrant.count()).toBe(0)

    // Apply mode with any ineligible allowlisted ID must abort the entire batch without writing!
    await expect(grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['401', '402'],
      now: TEST_CAMPAIGN_NOW,
    })).rejects.toThrow('ALLOWLIST_EXACT_MATCH_FAILED')
    expect(await prisma.trafficResetBenefitGrant.count()).toBe(0)

    // Apply exact approved allowlist twice: 100% idempotent
    const first = await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['401'],
      expectedCount: 1,
      now: TEST_CAMPAIGN_NOW,
    })
    const second = await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['401'],
      expectedCount: 1,
      now: TEST_CAMPAIGN_NOW,
    })
    expect(first.grantedNow).toBe(1)
    expect(first.grantIds).toHaveLength(1)
    expect(second.grantedNow).toBe(0)
    expect(second.alreadyGranted).toBe(1)
    expect(await prisma.trafficResetBenefitGrant.count({ where: { benefitCode: NEWYEAR_2027_BENEFIT_CODE } })).toBe(1)
    expect(await prisma.trafficResetGrantMail.count({ where: { benefitCode: NEWYEAR_2027_BENEFIT_CODE } })).toBe(1)

    // ConsoleMailer fallback MUST be rejected in live send so rows never falsely flip to `sent`
    mailRuntimeKind = 'console'
    await expect(dispatchNewYear2027GrantMails({
      dryRun: false,
      allowedGrantIds: first.grantIds,
      now: TEST_CAMPAIGN_NOW,
    })).rejects.toThrow('SMTP_NOT_CONFIGURED')
    expect(sendMailSpy).not.toHaveBeenCalled()

    // Switch back to real SMTP -> dispatches exactly once
    mailRuntimeKind = 'smtp'
    const mail1 = await dispatchNewYear2027GrantMails({
      dryRun: false,
      allowedGrantIds: first.grantIds,
      expectedCount: 1,
      now: TEST_CAMPAIGN_NOW,
    })
    const mail2 = await dispatchNewYear2027GrantMails({
      dryRun: false,
      allowedGrantIds: first.grantIds,
      now: TEST_CAMPAIGN_NOW,
    })
    expect(mail1.sent).toBe(1)
    expect(mail2.sent).toBe(0)
    expect(sendMailSpy).toHaveBeenCalledTimes(1)
    const sentMsg = sendMailSpy.mock.calls[0][0]
    expect(sentMsg.subject).toContain('战斗老母鸡套餐')
    expect(sentMsg.text).toContain('不支持 QQ 机器人兑换')
    expect(sentMsg.text).toContain('2027-02-20')
    expect(sentMsg.html).toContain('/?newyearReset=1')

    // Zero-usage status blocks intent creation cleanly while preserving available=1
    const status = await getWebNewYearResetStatus(zeroUsageUser.user.id)
    expect(status.eligible).toBe(true)
    expect(status.state).toBe('zero_usage')
    expect(status.grant?.available).toBe(1)
    await expect(createWebNewYearResetIntent(zeroUsageUser.user.id, { requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'TRAFFIC_RESET_INELIGIBLE' })
    expect(expiredUser.user.id).toBeTruthy()
    expect(lifetimeNullExpiryUser.user.id).toBeTruthy()
    expect(otherPlanUser.user.id).toBeTruthy()
    expect(bannedRemoteUser.user.id).toBeTruthy()
  })

  it('rolls back the ENTIRE batch atomically on mid-batch source loss and rejects targetAccountLinkId mismatch on multi-link users', async () => {
    const u1 = await createLinkedPlan4User('420')
    const u2 = await createLinkedPlan4User('421')

    // Mid-batch race: u2's order is refunded right after Phase 1 source check during preview -> Phase 2 single tx rolls back BOTH u1 and u2!
    onPreviewHook = async (xboardId) => {
      if (xboardId === '421') {
        await prisma.order.update({ where: { id: u2.order.id }, data: { status: 'refunded' } })
      }
    }
    await expect(grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['420', '421'],
      now: TEST_CAMPAIGN_NOW,
    })).rejects.toThrow('ALLOWLIST_SOURCE_CHANGED')
    onPreviewHook = null
    expect(await prisma.trafficResetBenefitGrant.count({ where: { benefitCode: NEWYEAR_2027_BENEFIT_CODE } })).toBe(0)
    expect(await prisma.trafficResetGrantMail.count({ where: { benefitCode: NEWYEAR_2027_BENEFIT_CODE } })).toBe(0)

    // Multi-link user: grant belongs to link 420; requesting allowlist ['422'] on same MoNexus user MUST reject targetAccountLinkId mismatch!
    const u1SecondLink = await createLinkedPlan4User('422', u1.user.id)
    expect(u1SecondLink.user.id).toBe(u1.user.id)
    const granted420 = await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['420'],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(granted420.grantedNow).toBe(1)

    const dryMismatch = await grantNewYear2027Snapshot({
      dryRun: true,
      allowedXboardUserIds: ['422'],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(dryMismatch.grantIds).toEqual([])
    expect(dryMismatch.skipped).toEqual([
      { userId: u1.user.id, accountLinkId: u1SecondLink.link.id, xboardUserId: '422', reason: 'TARGET_ACCOUNT_LINK_MISMATCH' },
    ])
    await expect(grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['422'],
      now: TEST_CAMPAIGN_NOW,
    })).rejects.toThrow('ALLOWLIST_EXACT_MATCH_FAILED')

    // Mixed batch (A already granted, B pending): if A's order is refunded during B's preview,
    // Phase 2 single tx MUST reject and roll back B's grant & mail too!
    const u3 = await createLinkedPlan4User('423')
    onPreviewHook = async (xboardId) => {
      if (xboardId === '423') {
        await prisma.order.update({ where: { id: u1.order.id }, data: { status: 'refunded' } })
        await prisma.trafficResetBenefitGrant.update({
          where: { userId_benefitCode: { userId: u1.user.id, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
          data: { status: 'revoked', revokedReason: 'NO_QUALIFYING_PURCHASE' },
        })
      }
    }
    await expect(grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['420', '423'],
      now: TEST_CAMPAIGN_NOW,
    })).rejects.toThrow('ALLOWLIST_SOURCE_CHANGED')
    onPreviewHook = null
    expect(await prisma.trafficResetBenefitGrant.findUnique({
      where: { userId_benefitCode: { userId: u3.user.id, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
    })).toBeNull()
    expect(await prisma.trafficResetGrantMail.count({ where: { userId: u3.user.id } })).toBe(0)
  })

  it('scopes mail dispatch strictly to allowedGrantIds, marks SMTP errors uncertain, and recovers stale sending leases to uncertain without resending', async () => {
    await createLinkedPlan4User('405')
    await createLinkedPlan4User('415')
    const granted = await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['405', '415'],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(granted.grantIds).toHaveLength(2)
    const [grant1Id, grant2Id] = granted.grantIds

    // Scoped send for grant1 ONLY: must NEVER touch grant2 even though both are pending
    sendMailSpy.mockRejectedValueOnce(new Error('SMTP_TIMEOUT'))
    const res1 = await dispatchNewYear2027GrantMails({
      dryRun: false,
      allowedGrantIds: [grant1Id],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(res1.uncertain).toBe(1)
    expect(sendMailSpy).toHaveBeenCalledTimes(1)
    expect((await prisma.trafficResetGrantMail.findUniqueOrThrow({ where: { grantId: grant2Id } })).status).toBe('pending')

    // Second run for grant1 does NOT auto-resend
    const res2 = await dispatchNewYear2027GrantMails({
      dryRun: false,
      allowedGrantIds: [grant1Id],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(res2.processed).toBe(0)
    expect(sendMailSpy).toHaveBeenCalledTimes(1)

    // Simulate process crash leaving grant2 stuck in `sending` with an expired lease
    await prisma.trafficResetGrantMail.update({
      where: { grantId: grant2Id },
      data: { status: 'sending', leaseToken: randomUUID(), leaseUntil: new Date(TEST_CAMPAIGN_NOW.getTime() - 10_000) },
    })
    const recovered = await dispatchNewYear2027GrantMails({
      dryRun: false,
      allowedGrantIds: [grant2Id],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(recovered.staleSendingRecovered).toBe(1)
    expect(recovered.sent).toBe(0)
    expect(sendMailSpy).toHaveBeenCalledTimes(1)
    expect((await prisma.trafficResetGrantMail.findUniqueOrThrow({ where: { grantId: grant2Id } }))).toMatchObject({
      status: 'uncertain',
      lastErrorCode: 'LEASE_EXPIRED_UNCERTAIN',
    })
  })

  it('retains unused credit across temporary subscription expiry, enforces XBoard capability gate, and succeeds after renewal before 2027-02-21', async () => {
    const a = await createLinkedPlan4User('406')
    await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['406'],
      now: TEST_CAMPAIGN_NOW,
    })

    // Subscription temporarily expires
    previewByUser.set('406', {
      plan_id: '4', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: pastExpiredAt, last_reset_at: null, reset_count: '2', next_reset_at: nextResetAt, u: '500', d: '500',
    })
    const expiredStatus = await getWebNewYearResetStatus(a.user.id)
    expect(expiredStatus.state).toBe('subscription_expired')
    expect(expiredStatus.grant?.status).toBe('active')
    expect(expiredStatus.grant?.available).toBe(1)
    await expect(createWebNewYearResetIntent(a.user.id, { requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'TRAFFIC_RESET_INELIGIBLE' })

    // Renewed back to plan 4, but XBoard plugin has NOT yet advertised `reset_newyear_2027_web` -> clean 503
    previewByUser.set('406', {
      plan_id: '4', transfer_enable: String(100 * 1024 * 1024 * 1024),
      expired_at: futureExpiredAt, last_reset_at: null, reset_count: '2', next_reset_at: nextResetAt, u: '104857600', d: '209715200',
    })
    supportsWebNewYearCap = false
    await expect(createWebNewYearResetIntent(a.user.id, { requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 503, code: 'TRAFFIC_RESET_UNAVAILABLE' })

    // XBoard patched -> succeeds cleanly!
    supportsWebNewYearCap = true
    const readyStatus = await getWebNewYearResetStatus(a.user.id)
    expect(readyStatus.state).toBe('ready')

    const intent = await createWebNewYearResetIntent(a.user.id, { requestId: randomUUID() })
    const confirmReqId = randomUUID()
    const [c1, c2] = await Promise.all([
      confirmWebNewYearReset(a.user.id, { intentId: intent.intentId, confirmationToken: intent.confirmationToken, requestId: confirmReqId }),
      confirmWebNewYearReset(a.user.id, { intentId: intent.intentId, confirmationToken: intent.confirmationToken, requestId: confirmReqId }),
    ])
    expect(c1.operationId).toBe(c2.operationId)

    await processResetOperation(c1.operationId)
    expect(dispatchedBenefitCodes).toEqual([NEWYEAR_2027_BENEFIT_CODE])

    const finalStatus = await getWebNewYearResetStatus(a.user.id)
    expect(finalStatus.state).toBe('consumed')
    expect(finalStatus.grant?.consumed).toBe(1)
    expect(finalStatus.grant?.available).toBe(0)
  })

  it('strictly isolates QQ bot channel and Web New Year campaign and preserves legacy QQ confirmation hash replay compatibility', async () => {
    const a = await createLinkedPlan4User('407')
    const other = await createLinkedPlan4User('408')
    await prisma.$transaction(tx => grantForOrderInTx(tx, a.order.id))
    await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['407'],
      now: TEST_CAMPAIGN_NOW,
    })

    const webIntent = await createWebNewYearResetIntent(a.user.id, { requestId: randomUUID() })
    await expect(resetIntentStatus(a.actor, webIntent.intentId)).rejects.toMatchObject({ status: 404 })
    await expect(confirmReset(a.actor, { intentId: webIntent.intentId, confirmationCode: 'AAAAAA', requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 404 })

    const webOp = await confirmWebNewYearReset(a.user.id, {
      intentId: webIntent.intentId,
      confirmationToken: webIntent.confirmationToken,
      requestId: randomUUID(),
    })
    await processResetOperation(webOp.operationId)

    await expect(resetStatus(a.actor, webOp.operationId)).rejects.toMatchObject({ status: 404 })
    const qqSummary = await benefitSummary(a.user.id, a.link.id)
    expect(qqSummary.successful).toBe(0)
    expect(qqSummary.freeReset?.available).toBe(1)

    await expect(getWebNewYearResetOperation(other.user.id, webOp.operationId)).rejects.toMatchObject({ status: 404 })
    await expect(getWebNewYearResetIntentStatus(other.user.id, webIntent.intentId)).rejects.toMatchObject({ status: 404 })

    const qqIntent = await createIntent(a.actor, { requestId: randomUUID() })
    await expect(getWebNewYearResetIntentStatus(a.user.id, qqIntent.intentId)).rejects.toMatchObject({ status: 404 })
    await expect(confirmWebNewYearReset(a.user.id, {
      intentId: qqIntent.intentId,
      confirmationToken: 'a'.repeat(32),
      requestId: randomUUID(),
    })).rejects.toMatchObject({ status: 404 })

    const qqConfirmReqId = randomUUID()
    const qqOp = await confirmReset(a.actor, {
      intentId: qqIntent.intentId,
      confirmationCode: qqIntent.confirmationCode,
      requestId: qqConfirmReqId,
    })
    const expectedLegacyHash = createHash('sha256')
      .update(JSON.stringify([qqIntent.intentId, a.actor.bindingId, 'confirm-reset']))
      .digest('hex')
    const persistedQqOp = await prisma.xboardTrafficResetOperation.findUniqueOrThrow({ where: { id: qqOp.operationId } })
    expect(persistedQqOp.requestHash).toBe(expectedLegacyHash)
    const replayedQqOp = await confirmReset(a.actor, {
      intentId: qqIntent.intentId,
      confirmationCode: qqIntent.confirmationCode,
      requestId: qqConfirmReqId,
    })
    expect(replayedQqOp).toMatchObject({ operationId: qqOp.operationId, replayed: true })
    await expect(getWebNewYearResetOperation(a.user.id, qqOp.operationId)).rejects.toMatchObject({ status: 404 })
  })

  it('rejects redemption after benefit expiration, handles remote BENEFIT_EXPIRED, and revokes grant when product 3 is refunded even if another product order exists on the same link', async () => {
    const a = await createLinkedPlan4User('409')
    // Attach a SECOND delivered order for a DIFFERENT product (id=999) to the exact same XBoard account link
    const otherProd = await prisma.product.create({
      data: { id: 999, name: 'Other Node Plan', price: 200, type: '网络节点', categoryId: await getActiveNetworkNodeCategoryId() },
    })
    const otherOrder = await prisma.order.create({
      data: { userId: a.user.id, productId: otherProd.id, price: 200, status: 'delivered', createdAt: new Date('2026-12-01T00:00:00Z') },
    })
    const otherNo = `MN-${otherOrder.id}`
    await prisma.fakaBridgeTask.create({
      data: {
        orderId: otherOrder.id, status: 'succeeded', completedAt: new Date('2026-12-01T00:05:00Z'),
        requestOrderNo: otherNo, xboardTradeNo: `TRADE-${otherNo}`, emailSnapshot: a.email, skuSnapshot: 'other-monthly',
      },
    })
    await prisma.deliveryRecord.create({
      data: { orderId: otherOrder.id, userId: a.user.id, productId: otherProd.id, deliveredAt: new Date('2026-12-01T00:05:00Z') },
    })
    await prisma.xboardAccountEvidence.create({
      data: {
        userId: a.user.id, sourceOrderId: otherOrder.id, accountLinkId: a.link.id,
        externalOrderNo: otherNo, emailSnapshot: a.email, proofKind: 'email_proof', proofVerifiedAt: new Date('2026-12-01T00:00:00Z'),
      },
    })

    await grantNewYear2027Snapshot({
      dryRun: false,
      allowedXboardUserIds: ['409'],
      now: TEST_CAMPAIGN_NOW,
    })
    expect(NEWYEAR_2027_EXPIRES_AT.toISOString()).toBe('2027-02-20T16:00:00.000Z')

    // Remote XBoard returning BENEFIT_EXPIRED releases reservation cleanly as terminal failed
    const intent = await createWebNewYearResetIntent(a.user.id, { requestId: randomUUID() })
    const op = await confirmWebNewYearReset(a.user.id, {
      intentId: intent.intentId,
      confirmationToken: intent.confirmationToken,
      requestId: randomUUID(),
    })
    vi.mocked(remote.callTrafficReset).mockImplementationOnce(async (_action, payload) => ({
      ok: true,
      httpStatus: 200,
      body: {
        ...envelope(),
        operation: {
          operation_id: payload.operation_id,
          payload_hash: remote.resetPayloadHash(payload),
          status: 'failed',
          error_code: 'BENEFIT_EXPIRED',
          before: null,
          after: null,
          completed_at: new Date().toISOString(),
        },
      },
    }))
    await processResetOperation(op.operationId)
    expect((await prisma.xboardTrafficResetOperation.findUniqueOrThrow({ where: { id: op.operationId } }))).toMatchObject({
      status: 'failed',
      errorCode: 'BENEFIT_EXPIRED',
      reservationApplied: false,
    })

    // Simulate expired benefit deadline locally
    await prisma.trafficResetBenefitGrant.update({
      where: { userId_benefitCode: { userId: a.user.id, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const expiredStatus = await getWebNewYearResetStatus(a.user.id)
    expect(expiredStatus.state).toBe('expired')
    await expect(createWebNewYearResetIntent(a.user.id, { requestId: randomUUID() }))
      .rejects.toMatchObject({ code: 'TRAFFIC_RESET_BENEFIT_EXPIRED' })

    // Restore future expiry then refund product 3 order -> MUST revoke even though product 999 order is still delivered!
    await prisma.trafficResetBenefitGrant.update({
      where: { userId_benefitCode: { userId: a.user.id, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
      data: { expiresAt: NEWYEAR_2027_EXPIRES_AT },
    })
    await prisma.$transaction(tx => transitionOrderStatus({ orderId: a.order.id, toStatus: 'disputed', actorRole: 'user', action: 'test.dispute' }, tx))
    await prisma.$transaction(tx => transitionOrderStatus({ orderId: a.order.id, toStatus: 'refunded', actorRole: 'admin', action: 'test.refund' }, tx))
    const revokedStatus = await getWebNewYearResetStatus(a.user.id)
    expect(revokedStatus.state).toBe('revoked')
  })
})
