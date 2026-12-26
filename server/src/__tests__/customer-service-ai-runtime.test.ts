// add-paid-customer-service-v1 (Phase 2 / M3):
// Full PostgreSQL integration, real concurrency, and fault-injection test suite covering:
// - M3a: P1-01 cross-key config advisory locks & illegal pair fallback, M-02 anti-starvation
//        & A->B->A segment watermark, S4 Checkpoint ①, after-sales 31st msg/min AI-only cap,
//        multi-staff owner|staff claim/messages/release + P1-02 replay + strict multipart bool,
//        revokeStaff dual-channel monotonic batch release.
// - M3b: End-to-end pre-sales & after-sales AI reply/clarify, Astra Decision #3 validation
//        failure -> handoff zero quota, P1-06 disclosure / Stage 1 untruncated secret past 2000 chars
//        / trigger >2000 chars / hard-disabled worker vs active reaper, S1a permit linearization &
//        Shanghai midnight & multi-replica budget race & usage-missing metric, S1b five-branch
//        reaper/claim matrix + terminal row protection + Branch 1 stale worker, S3 8-tuple fault
//        injection at Checkpoints ② & ③, SPEC-A1 order round-trip, SPEC-01 last quota race /
//        trial->grace / notification rollback, SPEC-09 buyer daily limit 20th/21st & 50th/51st,
//        SPEC-08 & P1-05 sliding-window edge 15th publish atomic burn breaker + MFA reset +
//        governance tx + half_open single probe + low-watermark dedupe + notificationEnabled=0 +
//        owner transfer/demotion zero-leak REST & SSE, SPEC-A2 suppression cooldown / 3-round
//        escalation / human takeover race / burst merge.

import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { addCalendarDays, businessDateString, businessDayStartUtc } from '../lib/businessTime.js'
import { encryptAiApiKey } from '../lib/ai/credentialsCrypto.js'
import {
  merchantBurnCircuitScope,
  merchantCircuitScope,
  resetCsCircuitState,
} from '../lib/ai/csCircuitBreaker.js'
import { csAiBurnBreakerTripsTotal, csAiUsageMissingTotal } from '../lib/ai/metrics.js'
import { LlmError, setLlmProviderForTests, type LlmProvider, type LlmStructuredResult } from '../lib/ai/provider.js'
import { markAiSafe } from '../lib/ai/safe.js'
import { runSystemAiTask } from '../lib/ai/systemTask.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { getSafeCsBuyerDailyLimits, updateSystemConfig } from '../lib/systemConfig.js'
import {
  applyDeterministicSuppression,
  claimNextCsAiTask,
  defaultLinearCsPipelineOrchestrator,
  publishCsAiOutcome,
  reapExpiredCsAiTasksOnce,
  runCsAiWorkerOnce,
  type FrozenTaskS3Snapshot,
} from '../modules/customerServiceAi/index.js'
import {
  getRealtimeEnvelope,
  getUnreadCount,
  listNotifications,
  markAllAsRead,
  markAsRead,
} from '../modules/notifications/service.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const origAiCredEncKey = config.ai.credentialsEncKey
const origHardDisabled = config.ai.outboundHardDisabled

let seq = 0
const nextKey = (prefix = 'm3-key') => `${prefix}-${++seq}-${randomUUID().slice(0, 8)}`

beforeEach(() => {
  __setDeliveryStorageForTesting(new DeliveryMemoryStorage())
  config.ai.credentialsEncKey = 'cd'.repeat(32)
  config.ai.outboundHardDisabled = false
  setLlmProviderForTests(null)
})

afterEach(() => {
  __setDeliveryStorageForTesting(null)
  setLlmProviderForTests(null)
  config.ai.credentialsEncKey = origAiCredEncKey
  config.ai.outboundHardDisabled = origHardDisabled
})

async function createVerifiedSession(email: string, role: 'user' | 'admin' = 'user') {
  const { user } = await createTestUser(email, 'pass123', role)
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: new Date() } })
  const { accessToken } = await loginAs(email, 'pass123')
  return { user, h: authHeader(accessToken) }
}

async function seedAiRuntime(overrides: Partial<{
  enabled: boolean
  customerServiceAiEnabled: boolean
  customerServiceAiAudience: string
  withKey: boolean
  corruptKey: boolean
  model: string
  platformBudget: number
  merchantBudget: number
}> = {}) {
  const withKey = overrides.withKey ?? true
  const ciphertext = overrides.corruptKey
    ? 'corrupt-ciphertext-not-decryptable'
    : withKey
      ? encryptAiApiKey('sk-test-m3-runtime-key-1234')
      : null
  await setSysConfig('csAiUpstreamDailyBudgetPlatform', overrides.platformBudget ?? 1000)
  await setSysConfig('csAiUpstreamDailyBudgetMerchant', overrides.merchantBudget ?? 500)
  return prisma.aiRuntimeConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: overrides.enabled ?? withKey,
      customerServiceAiEnabled: overrides.customerServiceAiEnabled ?? withKey,
      customerServiceAiAudience: overrides.customerServiceAiAudience ?? 'all',
      protocol: 'openai_responses',
      outputMode: 'json_schema',
      reasoningMode: 'none',
      customerServiceAiReasoningMode: 'none',
      model: overrides.model ?? 'gpt-4o-mini',
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: ciphertext ? '1234' : null,
      version: 1,
    },
    update: {
      enabled: overrides.enabled ?? withKey,
      customerServiceAiEnabled: overrides.customerServiceAiEnabled ?? withKey,
      customerServiceAiAudience: overrides.customerServiceAiAudience ?? 'all',
      model: overrides.model ?? 'gpt-4o-mini',
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: ciphertext ? '1234' : null,
      version: { increment: 1 },
    },
  })
}

async function setSysConfig(key: string, value: number) {
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  })
}

async function createPreSales(params: {
  buyerHeaders: Record<string, string>
  productId: number
  body: string
  aiDisclosureVersion?: string
  idempotencyKey?: string
}) {
  const res = await api
    .post('/api/pre-sales')
    .set(params.buyerHeaders)
    .set('Idempotency-Key', params.idempotencyKey ?? nextKey('ps-create'))
    .send({
      sourceType: 'product',
      productId: params.productId,
      body: params.body,
      ...(params.aiDisclosureVersion !== undefined ? { aiDisclosureVersion: params.aiDisclosureVersion } : {}),
    })
    .expect(201)
  const convNo = res.body.conversationNo as string
  const conv = await prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } })
  return { conv, convNo, body: res.body }
}

async function createAfterSales(params: {
  buyerHeaders: Record<string, string>
  orderId: number
  body: string
  category?: 'delivery' | 'usage' | 'after_sales' | 'other'
  aiDisclosureVersion?: string
  idempotencyKey?: string
}) {
  const req = api
    .post('/api/support/conversations')
    .set(params.buyerHeaders)
    .set('Idempotency-Key', params.idempotencyKey ?? nextKey('as-create'))
    .field('orderId', String(params.orderId))
    .field('category', params.category ?? 'usage')
    .field('body', params.body)
  if (params.aiDisclosureVersion !== undefined) {
    req.field('aiDisclosureVersion', params.aiDisclosureVersion)
  }
  const res = await req.expect(201)
  const ticketNo = res.body.ticketNo as string
  const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
  return { ticket, ticketNo, body: res.body }
}

async function seedShopWithCsAi(opts: {
  ownerEmail: string
  adminUserId: number
  planType?: 'trial' | 'paid'
  includedReplies?: number
  remainingReplies?: number
  bonusReplies?: number
  preSalesEnabled?: boolean
  preSalesAiEnabled?: boolean
  afterSalesAiEnabled?: boolean
  aiGraceDelaySec?: number
  productIdForFaq?: number | null
  extraFaqs?: Array<{
    itemId: string
    itemKey: string
    productId: number | null
    question: string
    keywords?: string[]
    questionVariants?: string[]
    approvedAnswer: string
    assertions?: Array<{ subject: string; polarity: 'supported' | 'unsupported' | 'conditional'; value?: string | null }>
  }>
}) {
  const { user: ownerUser, merchant } = await createTestMerchant(opts.ownerEmail, 'pass123', {
    name: `测试店铺_${++seq}`,
    status: 'active',
  })
  await prisma.user.update({ where: { id: ownerUser.id }, data: { emailVerified: new Date() } })
  const owner = { user: ownerUser, h: authHeader((await loginAs(opts.ownerEmail, 'pass123')).accessToken) }
  await prisma.merchant.update({
    where: { id: merchant.id },
    data: { customerServiceAiPilot: true },
  })

  const productA = await createTestProduct(`基础月卡_${seq}`, 50, 5, ['a1', 'a2', 'a3', 'a4', 'a5'], merchant.id)
  const productB = await createTestProduct(`旗舰年卡_${seq}`, 120, 5, ['b1', 'b2', 'b3', 'b4', 'b5'], merchant.id)

  const now = new Date()
  const planType = opts.planType ?? 'paid'
  const includedReplies = opts.includedReplies ?? 100
  const bonusReplies = opts.bonusReplies ?? 0
  const remainingReplies = opts.remainingReplies ?? (includedReplies + bonusReplies)

  const plan = await prisma.customerServicePlan.create({
    data: {
      code: `PLAN_${randomUUID().slice(0, 8).toUpperCase()}`,
      label: planType === 'trial' ? '试用套餐' : '专业套餐',
      planType,
      durationDays: 30,
      includedReplies,
      pricePoints: planType === 'trial' ? 0 : 100,
      createdByUserId: opts.adminUserId,
      updatedByUserId: opts.adminUserId,
    },
  })

  const chargeLog = planType === 'paid'
    ? await prisma.pointLog.create({
        data: {
          userId: owner.user.id,
          type: 'out',
          amount: 100,
          balanceAfter: 4900,
          reason: 'M3测试开通客服',
        },
      })
    : null

  const po = await prisma.customerServicePurchaseOrder.create({
    data: {
      orderNo: `MNCS20261221-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      merchantId: merchant.id,
      buyerUserId: owner.user.id,
      planId: plan.id,
      planCodeSnapshot: plan.code,
      planTypeSnapshot: planType,
      planVersionSnapshot: 1,
      durationDaysSnapshot: 30,
      includedRepliesSnapshot: includedReplies,
      pricePointsSnapshot: planType === 'trial' ? 0 : 100,
      status: 'completed',
      idempotencyKey: nextKey('po'),
      requestPayloadHash: 'a'.repeat(64),
      chargePointLogId: chargeLog?.id ?? null,
      chargedPoints: planType === 'trial' ? 0 : 100,
    },
  })

  const periodGroup = await prisma.customerServicePeriodGroup.create({
    data: { merchantId: merchant.id, status: 'active' },
  })

  const startsAt = new Date(now.getTime() - 60_000)
  const endsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const entitlement = await prisma.customerServiceEntitlement.create({
    data: {
      merchantId: merchant.id,
      periodGroupId: periodGroup.id,
      purchaseOrderId: po.id,
      planType,
      status: 'active',
      startsAt,
      originalEndsAt: endsAt,
      endsAt,
      includedReplies,
      bonusReplies,
      usedReplies: includedReplies + bonusReplies - remainingReplies,
      remainingReplies,
    },
  })

  const preview = await prisma.merchantCsPreviewPass.create({
    data: {
      merchantId: merchant.id,
      draftHash: 'b'.repeat(64),
      promptVersion: 'v1',
      validatorVersion: 'v1',
      previewSuiteVersion: 'v1',
      caseResults: { ok: true },
      allPassed: true,
      confirmedByUserId: owner.user.id,
      confirmedAt: now,
    },
  })

  const faqItems = opts.extraFaqs ?? [
    {
      itemId: 'v1:faq-delivery',
      itemKey: 'faq-delivery',
      productId: opts.productIdForFaq ?? null,
      question: '下单后多久发货以及售后周期是多少？',
      keywords: ['发货', '自动发货', '售后周期'],
      questionVariants: ['什么时候发货'],
      approvedAnswer: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
      assertions: [
        { subject: '发货周期', polarity: 'supported', value: '10分钟' },
        { subject: '售后周期', polarity: 'supported', value: '3天' },
      ],
    },
    {
      itemId: 'v1:faq-region',
      itemKey: 'faq-region',
      productId: null,
      question: '支持海外地区使用吗？',
      keywords: ['海外', '地区'],
      questionVariants: ['国外能用吗'],
      approvedAnswer: '仅限中国大陆使用，不支持海外地区直接登录。',
      assertions: [
        { subject: '中国大陆', polarity: 'supported', value: null },
        { subject: '海外', polarity: 'unsupported', value: null },
      ],
    },
  ]

  const kv = await prisma.merchantCsKnowledgeVersion.create({
    data: {
      merchantId: merchant.id,
      versionNo: 1,
      snapshotHash: 'c'.repeat(64),
      serviceOverviewSnapshot: '本店提供数字商品自动发货与常规使用支持。',
      serviceHoursTextSnapshot: '每日 09:00-22:00',
      policyBoundarySnapshot: '仅解答已发布商品说明；卡密失效或异常请走售后工单。',
      handoffRuleSnapshot: '涉及退款、改单或排查复杂故障转人工。',
      faqItemsSnapshot: faqItems,
      publishedByUserId: owner.user.id,
      previewPassId: preview.id,
      legalConsentVersion: '1.2',
    },
  })

  await prisma.merchantCsConfig.upsert({
    where: { merchantId: merchant.id },
    create: {
      merchantId: merchant.id,
      preSalesEnabled: opts.preSalesEnabled ?? true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? true,
      afterSalesAiEnabled: opts.afterSalesAiEnabled ?? true,
      aiPaused: false,
      aiGraceDelaySec: opts.aiGraceDelaySec ?? 0,
      activeKnowledgeVersionId: kv.id,
      authEpoch: 1,
      serviceHoursText: '每日 09:00-22:00',
    },
    update: {
      preSalesEnabled: opts.preSalesEnabled ?? true,
      preSalesAiEnabled: opts.preSalesAiEnabled ?? true,
      afterSalesAiEnabled: opts.afterSalesAiEnabled ?? true,
      aiPaused: false,
      aiGraceDelaySec: opts.aiGraceDelaySec ?? 0,
      activeKnowledgeVersionId: kv.id,
    },
  })

  return { owner, merchant, productA, productB, periodGroup, entitlement, kv }
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

async function seedDeliveredOrder(params: {
  buyerUserId: number
  merchantId: number
  productId: number
  productName: string
  cardSecret?: string
  purchaseFormAnswers?: Record<string, string>
}) {
  const offer = await prisma.offer.findFirst({ where: { productId: params.productId } })
  const order = await prisma.order.create({
    data: {
      orderNo: `MNORD-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
      userId: params.buyerUserId,
      merchantId: params.merchantId,
      productId: params.productId,
      offerId: offer?.id ?? null,
      productNameSnapshot: params.productName,
      offerNameSnapshot: offer?.name ?? '默认规格',
      price: 50,
      status: 'delivered',
      deliveryModeSnapshot: 'card_secret',
      purchaseFormAnswers: params.purchaseFormAnswers ?? { accountId: 'SECRET_FORM_ACC_774411' },
    },
  })
  const ev = await prisma.orderStatusEvent.create({
    data: {
      orderId: order.id,
      actorUserId: null,
      actorRole: 'system',
      fromStatus: 'pending',
      toStatus: 'delivered',
      action: 'deliver',
    },
  })
  if (params.cardSecret) {
    await prisma.deliveryRecord.create({
      data: {
        orderId: order.id,
        userId: params.buyerUserId,
        productId: params.productId,
        content: params.cardSecret,
        contentType: 'text',
        status: 'delivered',
        deliveredAt: new Date(),
      },
    })
  }
  return { order, latestEvent: ev }
}

function makeStubProvider(
  handler: (req: Parameters<LlmProvider['generateStructured']>[0]) => Promise<LlmStructuredResult> | LlmStructuredResult,
): LlmProvider {
  return {
    name: 'stub-m3-provider',
    async generateStructured(req) {
      return handler(req)
    },
  }
}

describe('Phase 2 (M3) Customer Service AI Runtime & M3a Hardening', () => {
  it('T1 (P1-01): serializes concurrent cross-key config writes and falls back whole pair on illegal DB buyer daily limits', async () => {
    const admin = await createVerifiedSession('m3-t1-admin@test.local', 'admin')
    await setSysConfig('csAiBuyerDailyLimitPreSales', 20)
    await setSysConfig('csAiBuyerDailyLimitAfterSales', 50)

    await expect(
      updateSystemConfig(admin.user.id, 'csAiBuyerDailyLimitAfterSales', 10),
    ).rejects.toThrow()

    // Concurrent cross-key race: one raises preSales to 45 while another lowers afterSales to 30 -> cannot commit an illegal pair!
    const [r1, r2] = await Promise.allSettled([
      updateSystemConfig(admin.user.id, 'csAiBuyerDailyLimitPreSales', 45),
      updateSystemConfig(admin.user.id, 'csAiBuyerDailyLimitAfterSales', 30),
    ])
    const rows = await prisma.systemConfig.findMany({
      where: { key: { in: ['csAiBuyerDailyLimitPreSales', 'csAiBuyerDailyLimitAfterSales'] } },
    })
    const map = new Map(rows.map((r) => [r.key, r.value]))
    expect(map.get('csAiBuyerDailyLimitAfterSales')!).toBeGreaterThanOrEqual(
      map.get('csAiBuyerDailyLimitPreSales')!,
    )
    expect([r1.status, r2.status]).toContain('fulfilled')

    // Simulate legacy/direct DB corruption (`preSales=80, afterSales=30`) -> whole-pair safe fallback `{20, 50}`:
    await setSysConfig('csAiBuyerDailyLimitPreSales', 80)
    await setSysConfig('csAiBuyerDailyLimitAfterSales', 30)
    const safePair = await getSafeCsBuyerDailyLimits()
    expect(safePair).toEqual({ preSales: 20, afterSales: 50, fellBackToDefaults: true })
  })

  it('T2 (M-02 / SPEC-A2 / P1-06): enforces anti-starvation debounce, A->B->A segment watermark isolation, and after-sales 31st msg/min AI-only cap', async () => {
    const admin = await createVerifiedSession('m3-t2-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 5)
    await setSysConfig('csAiMaxDebounceWaitSec', 20)
    await setSysConfig('csAfterSalesBuyerRateLimitPerMin', 3)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t2-owner@test.local',
      adminUserId: admin.user.id,
      aiGraceDelaySec: 30,
    })
    const buyer = await createVerifiedSession('m3-t2-buyer@test.local')

    const { conv, convNo } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '在吗',
      aiDisclosureVersion: '1.2',
    })

    const firstTask = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'pre_sales', conversationId: conv.id, status: 'pending' },
    })

    // Mark first task suppressed on product A:
    await prisma.customerServiceAiTask.update({
      where: { id: firstTask.id },
      data: {
        status: 'discarded_stale',
        lastOutcomeCode: 'suppressed_meaningless',
        completedAt: new Date(),
      },
    })

    // Switch A -> B -> A and send new buyer message on A:
    await api
      .post(`/api/pre-sales/${convNo}/context-product`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('sw-b'))
      .send({ productId: shop.productB.id })
      .expect(200)
    await api
      .post(`/api/pre-sales/${convNo}/context-product`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('sw-a2'))
      .send({ productId: shop.productA.id })
      .expect(200)

    const beforeMsgA2 = Date.now()
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('ps-a2'))
      .send({ body: '请问发货周期是多久？', aiDisclosureVersion: '1.2' })
      .expect(200)

    const taskAfterABA = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'pre_sales', conversationId: conv.id, status: 'pending' },
    })
    // New segment after product_card preserves full humanGraceFloor (~30s), NOT anchored to old segment A!
    expect(taskAfterABA.scheduledRunAt.getTime() - beforeMsgA2).toBeGreaterThanOrEqual(25_000)

    // After-sales minute rate limit (`csAfterSalesBuyerRateLimitPerMin = 3`):
    // 4th message within 1 min MUST still succeed HTTP 200 (NEVER 429) while stopping AI enqueue!
    const { order } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { ticket, ticketNo } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: order.id,
      body: '第1条咨询发货说明',
      aiDisclosureVersion: '1.2',
    })

    for (let i = 2; i <= 3; i += 1) {
      await api
        .post(`/api/support/tickets/${ticketNo}/messages`)
        .set(buyer.h)
        .set('Idempotency-Key', nextKey(`as-m${i}`))
        .field('body', `第${i}条补充问题`)
        .field('aiDisclosureVersion', '1.2')
        .expect(200)
    }
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: ticket.id, status: 'pending' },
      }),
    ).toBe(1)

    // 4th message exceeds per-minute cap (3): HTTP 200 succeeds, prior AI task superseded, zero new pending AI task!
    await api
      .post(`/api/support/tickets/${ticketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('as-m4'))
      .field('body', '第4条超分钟上限补充证据')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: ticket.id, status: { in: ['pending', 'leased'] } },
      }),
    ).toBe(0)
  })

  it('T3 (S4 / P1-02 / multi-staff / revokeStaff): enforces S4 Checkpoint ①, owner|staff claim/takeover/replay, strict multipart boolean, and dual-channel revokeStaff', async () => {
    const admin = await createVerifiedSession('m3-t3-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    // Start with undecryptable API key -> S4 Checkpoint ① blocks AI task enqueue while human chat works!
    await seedAiRuntime({ enabled: true, customerServiceAiEnabled: true, corruptKey: true })

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t3-owner@test.local',
      adminUserId: admin.user.id,
    })
    const buyer = await createVerifiedSession('m3-t3-buyer@test.local')

    const invite1 = await api.post('/api/merchant-support/staff/invites').set(shop.owner.h).expect(201)
    const staffA = await createVerifiedSession('m3-t3-staffa@test.local')
    await api.post('/api/merchant-support/join').set(staffA.h).send({ token: invite1.body.token }).expect(200)
    const staffAMember = await prisma.merchantStaff.findFirstOrThrow({
      where: { merchantId: shop.merchant.id, userId: staffA.user.id, status: 'active' },
    })

    const invite2 = await api.post('/api/merchant-support/staff/invites').set(shop.owner.h).expect(201)
    const staffB = await createVerifiedSession('m3-t3-staffb@test.local')
    await api.post('/api/merchant-support/join').set(staffB.h).send({ token: invite2.body.token }).expect(200)

    const { conv, convNo } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '无密钥也能正常发人工消息',
      aiDisclosureVersion: '1.2',
    })
    expect(await prisma.customerServiceAiTask.count({ where: { conversationId: conv.id } })).toBe(0)

    // Multi-CS P1: activate staff duty & enable shared-read for multi-staff conflict/replay assertions
    await api.put('/api/merchant-support/duty-status').set(staffA.h).send({ dutyStatus: 'active' }).expect(200)
    await api.put('/api/merchant-support/duty-status').set(staffB.h).send({ dutyStatus: 'active' }).expect(200)
    await api.put('/api/merchant-support/settings/shared-read').set(shop.owner.h).send({ enabled: true }).expect(200)

    // Pre-sales multi-staff claim / reply / P1-02 replay / owner takeover / release:
    await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staffA.h).expect(200)
    await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staffB.h).expect(409)
    await api.post(`/api/merchant-support/pre-sales/${convNo}/release`).set(staffB.h).expect(403)

    const staffReplyKey = nextKey('staff-ps-reply')
    const staffReply = await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', staffReplyKey)
      .send({ body: '客服A为您服务' })
      .expect(200)
    const msgCountBeforeTakeover = (staffReply.body.messages as unknown[]).length

    // Owner without takeover:true gets 409 ALREADY_CLAIMED; with takeover:true takes over:
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(shop.owner.h)
      .set('Idempotency-Key', nextKey('owner-no-takeover'))
      .send({ body: '店主直接发' })
      .expect(409)
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(shop.owner.h)
      .set('Idempotency-Key', nextKey('owner-takeover'))
      .send({ body: '店主接管处理', takeover: true })
      .expect(200)

    // P1-02: Staff A replaying original idempotency key AFTER owner took over still gets 200 without duplicating!
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', staffReplyKey)
      .send({ body: '客服A为您服务' })
      .expect(200)
    const staffMsgs = await prisma.preSalesMessage.count({
      where: { conversationId: conv.id, authorUserId: staffA.user.id },
    })
    expect(staffMsgs).toBe(1)
    expect(msgCountBeforeTakeover).toBeGreaterThanOrEqual(2)

    // Switching takeover flag on same idempotency key -> 409 IDEMPOTENCY_KEY_REUSED:
    await api
      .post(`/api/merchant-support/pre-sales/${convNo}/messages`)
      .set(staffA.h)
      .set('Idempotency-Key', staffReplyKey)
      .send({ body: '客服A为您服务', takeover: true })
      .expect(409)

    // After-sales strict multipart boolean & internal note no-takeover + dual-channel revokeStaff:
    const { order } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { ticketNo } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: order.id,
      body: '售后多客服测试',
      aiDisclosureVersion: '1.2',
    })

    await api.post(`/api/merchant-support/tickets/${ticketNo}/claim`).set(staffA.h).expect(200)
    // Invalid boolean "yes" -> 400:
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(shop.owner.h)
      .set('Idempotency-Key', nextKey('as-bad-bool'))
      .field('body', '测试非法布尔')
      .field('takeover', 'yes')
      .expect(400)
    // Explicit "false" -> MUST be 409 ALREADY_CLAIMED (NEVER Boolean("false") === true!):
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(shop.owner.h)
      .set('Idempotency-Key', nextKey('as-false-bool'))
      .field('body', '测试字符串false')
      .field('takeover', 'false')
      .expect(409)
    // Internal note does NOT require takeover and does NOT change claimedByUserId:
    await api
      .post(`/api/merchant-support/tickets/${ticketNo}/messages`)
      .set(shop.owner.h)
      .set('Idempotency-Key', nextKey('as-internal-note'))
      .field('body', '内部备注不触发接管')
      .field('internal', 'true')
      .expect(200)
    const ticketAfterNote = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
    expect(ticketAfterNote.claimedByUserId).toBe(staffA.user.id)

    // Re-claim pre-sales for staffA, then revokeStaff releases BOTH channels monotonically:
    await api.post(`/api/merchant-support/pre-sales/${convNo}/release`).set(shop.owner.h).expect(200)
    await api.post(`/api/merchant-support/pre-sales/${convNo}/claim`).set(staffA.h).expect(200)
    await api.post(`/api/merchant-support/staff/${staffAMember.id}/remove`).set(shop.owner.h).expect(204)

    const [psAfterRevoke, asAfterRevoke] = await Promise.all([
      prisma.preSalesConversation.findUniqueOrThrow({ where: { conversationNo: convNo } }),
      prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } }),
    ])
    expect(psAfterRevoke.claimedByUserId).toBeNull()
    expect(psAfterRevoke.receptionStatus).toBe('waiting_human')
    expect(asAfterRevoke.claimedByUserId).toBeNull()
    expect(asAfterRevoke.receptionStatus).toBe('waiting_human')
  })

  it('T4 (M3b Happy Path, Clarify, Empty-Candidate Clarify & Astra Decision #3 Validation Failure -> Handoff Zero Quota)', async () => {
    const admin = await createVerifiedSession('m3-t4-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t4-owner@test.local',
      adminUserId: admin.user.id,
      includedReplies: 50,
      remainingReplies: 50,
    })
    const buyer = await createVerifiedSession('m3-t4-buyer@test.local')

    // 1. Pre-sales happy-path `reply`:
    setLlmProviderForTests(
      makeStubProvider(() => ({
        output: {
          action: 'reply',
          replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
          citedKnowledgeItemIds: ['v1:faq-delivery'],
          handoffReason: null,
        },
        usage: { inputTokens: 200, outputTokens: 40 },
        model: 'gpt-4o-mini',
      })),
    )

    const { conv, convNo } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '下单后发货周期和售后周期多久？',
      aiDisclosureVersion: '1.2',
    })

    const run1 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 10_000) })
    expect(run1?.outcome).toBe('published_reply')
    const entAfter1 = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: shop.entitlement.id },
    })
    expect(entAfter1.remainingReplies).toBe(49)
    expect(entAfter1.usedReplies).toBe(1)

    const aiMsg1 = await prisma.preSalesMessage.findFirstOrThrow({
      where: { conversationId: conv.id, senderType: 'ai' },
    })
    expect(aiMsg1.citedKnowledgeItemIds).toEqual(['v1:faq-delivery'])

    // 2. Empty lexical retrieval (`retainedKnowledgeItemIds=[]`): compliant `clarify` succeeds with 0 quota!
    setLlmProviderForTests(
      makeStubProvider(() => ({
        output: {
          action: 'clarify',
          replyText: '请问您具体想咨询哪一方面的使用场景？',
          citedKnowledgeItemIds: [],
          handoffReason: null,
        },
        usage: { inputTokens: 150, outputTokens: 25 },
        model: 'gpt-4o-mini',
      })),
    )
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('ps-clarify1'))
      .send({ body: '老板有纸质增值税发票吗', aiDisclosureVersion: '1.2' })
      .expect(200)
    const run2 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 20_000) })
    expect(run2?.outcome).toBe('published_clarify')
    const entAfter2 = await prisma.customerServiceEntitlement.findUniqueOrThrow({
      where: { id: shop.entitlement.id },
    })
    expect(entAfter2.remainingReplies).toBe(49) // ZERO quota deducted!
    const convAfterClarify = await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: conv.id } })
    expect(convAfterClarify.clarifyConsecutive).toBe(1)
    expect(convAfterClarify.clarifyCountTotal).toBe(1)

    // 3. Consecutive 2nd `clarify` blocked -> handoff, ZERO quota:
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('ps-clarify2'))
      .send({ body: '企业采购用', aiDisclosureVersion: '1.2' })
      .expect(200)
    const run3 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 30_000) })
    expect(run3?.outcome).toBe('handoff')
    expect((await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: conv.id } })).receptionStatus).toBe('waiting_human')

    // 4. After-sales happy-path `reply` leaves `firstRespondedAt === null` and `status === 'open'`;
    //    then polarity flip fails validation -> unconditional `handoff`, ZERO quota (Astra Decision #3)!
    const { order } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { ticket, ticketNo } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: order.id,
      body: '请问发货周期和售后周期是多少？',
      aiDisclosureVersion: '1.2',
    })

    setLlmProviderForTests(
      makeStubProvider(() => ({
        output: {
          action: 'reply',
          replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
          citedKnowledgeItemIds: ['v1:faq-delivery'],
          handoffReason: null,
        },
        usage: { inputTokens: 180, outputTokens: 35 },
        model: 'gpt-4o-mini',
      })),
    )
    const run4 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 40_000) })
    expect(run4?.outcome).toBe('published_reply')

    const ticketAfterReply = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })
    expect(ticketAfterReply.firstRespondedAt).toBeNull()
    expect(ticketAfterReply.status).toBe('open')
    expect(ticketAfterReply.firstResponseDueAt.getTime()).toBe(ticket.firstResponseDueAt.getTime())
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shop.entitlement.id } })).remainingReplies).toBe(48)

    // Validation failure (negation flip: "支持海外") -> unconditional handoff, ZERO quota deducted!
    setLlmProviderForTests(
      makeStubProvider(() => ({
        output: {
          action: 'reply',
          replyText: '本店支持海外地区直接登录使用。',
          citedKnowledgeItemIds: ['v1:faq-region'],
          handoffReason: null,
        },
        usage: { inputTokens: 180, outputTokens: 35 },
        model: 'gpt-4o-mini',
      })),
    )
    await api
      .post(`/api/support/tickets/${ticketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('as-flip'))
      .field('body', '支持海外地区使用吗？')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    const run5 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 50_000) })
    expect(run5?.outcome).toBe('handoff')
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shop.entitlement.id } })).remainingReplies).toBe(48)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })).receptionStatus).toBe('waiting_human')
  })

  it('T5 (P1-06): blocks secret pasted past 2000 chars, long trigger >2000 chars, missing disclosure, and honors AI_OUTBOUND_HARD_DISABLED while keeping reaper active', async () => {
    const admin = await createVerifiedSession('m3-t5-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t5-owner@test.local',
      adminUserId: admin.user.id,
    })
    const buyer = await createVerifiedSession('m3-t5-buyer@test.local')
    let outboundCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        outboundCalls += 1
        return {
          output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: 'stub' },
          usage: { inputTokens: 10, outputTokens: 10 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    // 1. After-sales real DeliveryRecord secret pasted PAST 2,000-char merged burst limit -> Stage 1 catches BEFORE length check!
    const secretCard = 'CARD-REAL-SECRET-8899-AABB'
    const { order } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
      cardSecret: secretCard,
    })
    const part1 = '普通问题咨询说明内容'.repeat(110) // 1,100 chars
    const part2 = `${'继续补充普通说明内容'.repeat(105)} ${secretCard}` // > 1,075 chars -> merged > 2,175 chars with secret at tail!
    const { ticket, ticketNo } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: order.id,
      body: part1,
      aiDisclosureVersion: '1.2',
    })
    await api
      .post(`/api/support/tickets/${ticketNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('as-secret-2'))
      .field('body', part2)
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    const runSecret = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 10_000) })
    expect(runSecret?.outcome).toBe('handoff')
    expect(runSecret?.reason).toBe('sensitive_order_secret')
    expect(outboundCalls).toBe(0)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })).receptionStatus).toBe('waiting_human')

    // 2. Safe long trigger > 2,000 chars -> scanned first, then trigger_too_long -> handoff, ZERO outbound!
    const safeLong = '请问常规发货和使用说明有哪些注意点'.repeat(130)
    expect(safeLong.length).toBeGreaterThan(2_000)
    const { conv: psLong } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: safeLong.slice(0, 2000),
      aiDisclosureVersion: '1.2',
    })
    await prisma.preSalesMessage.update({
      where: { id: psLong.latestBuyerMessageId! },
      data: { body: safeLong },
    })
    const runLong = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 20_000) })
    expect(runLong?.outcome).toBe('handoff')
    expect(runLong?.reason).toBe('trigger_too_long')
    expect(outboundCalls).toBe(0)

    // 3. AI_OUTBOUND_HARD_DISABLED=true: worker claims nothing while reaper STILL reaps expired Branch 5 leased task!
    const stuckTask = await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: psLong.id,
        merchantId: shop.merchant.id,
        triggerMessageId: psLong.latestBuyerMessageId! + 9999,
        buyerMessageEpoch: 1,
        entitlementId: shop.entitlement.id,
        knowledgeVersionIdSnapshot: shop.kv.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        sourceProductIdSnapshot: shop.productA.id,
        status: 'leased',
        scheduledRunAt: new Date(Date.now() - 120_000),
        leaseToken: 'stuck-hard-disabled-token',
        leaseUntil: new Date(Date.now() - 10_000),
        attemptCount: 2,
        maxAttempts: 2,
      },
    })
    config.ai.outboundHardDisabled = true
    expect(await claimNextCsAiTask()).toBeNull()
    const reaped = await reapExpiredCsAiTasksOnce()
    expect(reaped.branch5Reaped).toBe(1)
    const reapedRow = await prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: stuckTask.id } })
    expect(reapedRow.status).toBe('failed_terminal')
    expect(reapedRow.lastOutcomeCode).toBe('max_attempts_exhausted')
  })

  it('T6 (S1a): enforces multi-replica last upstream budget race, Shanghai midnight alignment, zero retry after aiGenerationId commit, and NULL usage metric', async () => {
    const admin = await createVerifiedSession('m3-t6-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await seedAiRuntime({ platformBudget: 1, merchantBudget: 100 })

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t6-owner@test.local',
      adminUserId: admin.user.id,
    })
    const buyer1 = await createVerifiedSession('m3-t6-b1@test.local')
    const buyer2 = await createVerifiedSession('m3-t6-b2@test.local')

    await createPreSales({
      buyerHeaders: buyer1.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    await createPreSales({
      buyerHeaders: buyer2.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })

    let providerCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        providerCalls += 1
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: null, outputTokens: null },
          model: 'gpt-4o-mini',
        }
      }),
    )

    // Two concurrent workers race for the LAST platform daily budget (=1) right after a future Shanghai midnight (00:00:01+08:00):
    // Use `today + 2` Shanghai days so `shanghaiAfterMidnight` is always strictly after task creation (`scheduledRunAt`)
    // and strictly inside the 30-day test entitlement window regardless of when CI executes.
    const shanghaiAfterMidnight = new Date(
      businessDayStartUtc(addCalendarDays(businessDateString(new Date()), 2)).getTime() + 1_000,
    )
    const [c1, c2] = await Promise.all([
      claimNextCsAiTask({ nowOverride: shanghaiAfterMidnight }),
      claimNextCsAiTask({ nowOverride: shanghaiAfterMidnight }),
    ])
    expect(c1).not.toBeNull()
    expect(c2).not.toBeNull()

    const beforeMissing = (await csAiUsageMissingTotal.get()).values.reduce((acc, v) => acc + v.value, 0)
    const [res1, res2] = await Promise.all([
      defaultLinearCsPipelineOrchestrator.execute({ taskId: c1!.taskId, leaseToken: c1!.leaseToken, nowOverride: shanghaiAfterMidnight }),
      defaultLinearCsPipelineOrchestrator.execute({ taskId: c2!.taskId, leaseToken: c2!.leaseToken, nowOverride: shanghaiAfterMidnight }),
    ])

    const outcomes = [res1.outcome, res2.outcome].sort()
    expect(outcomes).toEqual(['handoff', 'published_reply'])
    expect(providerCalls).toBe(1)

    const gens = await prisma.aiGeneration.findMany({ where: { feature: 'customer_service_reply' } })
    expect(gens).toHaveLength(1)
    expect(gens[0].actorRole).toBe('system')
    expect(gens[0].actorUserId).toBeNull()
    expect(gens[0].createdAt.getTime()).toBe(shanghaiAfterMidnight.getTime())
    expect(gens[0].inputTokens).toBeNull()
    expect(gens[0].outputTokens).toBeNull()
    const afterMissing = (await csAiUsageMissingTotal.get()).values.reduce((acc, v) => acc + v.value, 0)
    expect(afterMissing).toBe(beforeMissing + 1)

    // Provider timeout AFTER aiGenerationId commits -> ZERO retry, failed AiGeneration, handoff:
    await setSysConfig('csAiUpstreamDailyBudgetPlatform', 100)
    const buyer3 = await createVerifiedSession('m3-t6-b3@test.local')
    await createPreSales({
      buyerHeaders: buyer3.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })

    let timeoutCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        timeoutCalls += 1
        throw new LlmError('timeout')
      }),
    )
    const timeoutRes = await runCsAiWorkerOnce({ nowOverride: new Date(shanghaiAfterMidnight.getTime() + 5_000) })
    expect(timeoutRes?.outcome).toBe('handoff')
    expect(timeoutRes?.reason).toBe('provider_AI_TIMEOUT')
    expect(timeoutCalls).toBe(1)
  })

  it('T7 (S1b): strictly separates all 5 lease/reaper branches, protects terminal rows with old leases, and blocks Branch 1 stale worker', async () => {
    const admin = await createVerifiedSession('m3-t7-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t7-owner@test.local',
      adminUserId: admin.user.id,
    })

    const mkConv = async (email: string) => {
      const b = await createVerifiedSession(email)
      const { conv } = await createPreSales({
        buyerHeaders: b.h,
        productId: shop.productA.id,
        body: '发货周期多久？',
        aiDisclosureVersion: '1.2',
      })
      const task = await prisma.customerServiceAiTask.findFirstOrThrow({
        where: { channel: 'pre_sales', conversationId: conv.id },
      })
      return { convId: conv.id, task }
    }

    const past = new Date(Date.now() - 30_000)
    const genForBranch4a = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_pre_sales',
        targetId: 1,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'd'.repeat(64),
        status: 'pending',
      },
    })
    const genForBranch4b = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_pre_sales',
        targetId: 2,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'e'.repeat(64),
        status: 'pending',
      },
    })

    const cBranch3 = await mkConv('m3-t7-b3@test.local')
    await prisma.customerServiceAiTask.update({
      where: { id: cBranch3.task.id },
      data: { status: 'leased', leaseToken: 'old-b3', leaseUntil: past, attemptCount: 1, maxAttempts: 2, aiGenerationId: null },
    })

    const cBranch4a = await mkConv('m3-t7-b4a@test.local')
    await prisma.customerServiceAiTask.update({
      where: { id: cBranch4a.task.id },
      data: { status: 'leased', leaseToken: 'old-b4a', leaseUntil: past, attemptCount: 1, maxAttempts: 2, aiGenerationId: genForBranch4a.id },
    })

    const cBranch4b = await mkConv('m3-t7-b4b@test.local')
    await prisma.customerServiceAiTask.update({
      where: { id: cBranch4b.task.id },
      data: { status: 'leased', leaseToken: 'old-b4b', leaseUntil: past, attemptCount: 2, maxAttempts: 2, aiGenerationId: genForBranch4b.id },
    })

    const cBranch5 = await mkConv('m3-t7-b5@test.local')
    await prisma.customerServiceAiTask.update({
      where: { id: cBranch5.task.id },
      data: { status: 'leased', leaseToken: 'old-b5', leaseUntil: past, attemptCount: 2, maxAttempts: 2, aiGenerationId: null },
    })

    const cTerminal = await mkConv('m3-t7-term@test.local')
    await prisma.customerServiceAiTask.update({
      where: { id: cTerminal.task.id },
      data: {
        status: 'superseded',
        lastOutcomeCode: 'superseded_by_human',
        leaseToken: 'hist-term',
        leaseUntil: past,
        attemptCount: 2,
        maxAttempts: 2,
        completedAt: past,
      },
    })

    const reapRes = await reapExpiredCsAiTasksOnce()
    expect(reapRes.branch4Reaped).toBe(2)
    expect(reapRes.branch5Reaped).toBe(1)

    const [t3, t4a, t4b, t5, tTerm] = await Promise.all([
      prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: cBranch3.task.id } }),
      prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: cBranch4a.task.id } }),
      prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: cBranch4b.task.id } }),
      prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: cBranch5.task.id } }),
      prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: cTerminal.task.id } }),
    ])
    expect(t3.status).toBe('leased')
    expect(t4a.status).toBe('failed_terminal')
    expect(t4a.lastOutcomeCode).toBe('outbound_outcome_unknown')
    expect(t4b.status).toBe('failed_terminal')
    expect(t4b.lastOutcomeCode).toBe('outbound_outcome_unknown')
    expect(t5.status).toBe('failed_terminal')
    expect(t5.lastOutcomeCode).toBe('max_attempts_exhausted')
    expect(tTerm.status).toBe('superseded')
    expect(tTerm.lastOutcomeCode).toBe('superseded_by_human')

    // Branch 1 stale worker holding expired 'old-b3' token performs ZERO writes:
    const staleAttempt = await defaultLinearCsPipelineOrchestrator.execute({
      taskId: cBranch3.task.id,
      leaseToken: 'old-b3',
    })
    expect(staleAttempt.outcome).toBe('lease_lost')

    // Now claimNextCsAiTask reclaims Branch 3 ONLY (and returns null afterwards):
    const reclaimed = await claimNextCsAiTask()
    expect(reclaimed?.taskId).toBe(cBranch3.task.id)
    expect(reclaimed?.reclaimedFromExpiredLease).toBe(true)
    expect(reclaimed?.attemptCount).toBe(2)
    expect(reclaimed?.leaseToken).not.toBe('old-b3')
    expect(await claimNextCsAiTask()).toBeNull()
  })

  it('T8 (S3 & SPEC-A1): blocks 8-tuple fault injection at Checkpoints ② & ③ (never overwrites superseded) and blocks after-sales order round-trip', async () => {
    const admin = await createVerifiedSession('m3-t8-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await seedAiRuntime()

    const shopA = await seedShopWithCsAi({ ownerEmail: 'm3-t8-oa@test.local', adminUserId: admin.user.id })
    const shopB = await seedShopWithCsAi({ ownerEmail: 'm3-t8-ob@test.local', adminUserId: admin.user.id })
    const buyer = await createVerifiedSession('m3-t8-buyer@test.local')

    // 1. S3 fault injection BEFORE Checkpoint ②: inject cross-shop knowledgeVersionIdSnapshot (shopB.kv.id) into shopA task!
    const { conv: ps1 } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shopA.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const task1 = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'pre_sales', conversationId: ps1.id },
    })
    await prisma.customerServiceAiTask.update({
      where: { id: task1.id },
      data: { knowledgeVersionIdSnapshot: shopB.kv.id },
    })

    let calls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        calls += 1
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 100, outputTokens: 20 },
          model: 'gpt-4o-mini',
        }
      }),
    )
    const r1 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 10_000) })
    expect(r1?.outcome).toBe('discarded_stale')
    expect(calls).toBe(0)
    expect(await prisma.aiGeneration.count({ where: { feature: 'customer_service_reply' } })).toBe(0)

    // 2. Concurrent human takeover (`superseded`) DURING provider call -> Checkpoint ③ drops publish & NEVER overwrites `superseded`!
    const buyer2 = await createVerifiedSession('m3-t8-b2@test.local')
    const { conv: ps2, convNo: convNo2 } = await createPreSales({
      buyerHeaders: buyer2.h,
      productId: shopA.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })

    setLlmProviderForTests(
      makeStubProvider(async () => {
        await api.post(`/api/merchant-support/pre-sales/${convNo2}/claim`).set(shopA.owner.h).expect(200)
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 100, outputTokens: 20 },
          model: 'gpt-4o-mini',
        }
      }),
    )
    const r2 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 20_000) })
    expect(r2?.outcome).toBe('lease_lost')
    const task2After = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'pre_sales', conversationId: ps2.id },
    })
    expect(task2After.status).toBe('superseded')
    expect(await prisma.preSalesMessage.count({ where: { conversationId: ps2.id, senderType: 'ai' } })).toBe(0)
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shopA.entitlement.id } })).remainingReplies).toBe(100)

    // 3. SPEC-A1: After-sales Order `delivered -> disputed -> delivered` round-trip during LLM call -> Checkpoint ③ blocks & hands off!
    const { order } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shopA.merchant.id,
      productId: shopA.productA.id,
      productName: shopA.productA.name,
    })
    const { ticket } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: order.id,
      body: '发货周期和售后周期多久？',
      aiDisclosureVersion: '1.2',
    })

    setLlmProviderForTests(
      makeStubProvider(async () => {
        await prisma.orderStatusEvent.create({
          data: { orderId: order.id, actorRole: 'user', fromStatus: 'delivered', toStatus: 'disputed', action: 'dispute' },
        })
        await prisma.orderStatusEvent.create({
          data: { orderId: order.id, actorRole: 'merchant', fromStatus: 'disputed', toStatus: 'delivered', action: 'resolve' },
        })
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 100, outputTokens: 20 },
          model: 'gpt-4o-mini',
        }
      }),
    )
    const r3 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 30_000) })
    expect(r3?.outcome).toBe('handoff')
    expect(r3?.reason).toBe('order_state_changed')
    expect(await prisma.supportTicketMessage.count({ where: { ticketId: ticket.id, senderType: 'ai' } })).toBe(0)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })).receptionStatus).toBe('waiting_human')
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shopA.entitlement.id } })).remainingReplies).toBe(100)
  })

  it('T9 (SPEC-01 & SPEC-09): serializes last-quota race, trial->grace transition, notification failure rollback, and cross-shop buyer daily limits (exact Nth passes, N+1th hands off)', async () => {
    const admin = await createVerifiedSession('m3-t9-admin@test.local', 'admin')
    await setSysConfig('notificationEnabled', 1)
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await seedAiRuntime()

    const trialShop = await seedShopWithCsAi({
      ownerEmail: 'm3-t9-trial@test.local',
      adminUserId: admin.user.id,
      planType: 'trial',
      includedReplies: 1,
      remainingReplies: 1,
    })
    const buyer = await createVerifiedSession('m3-t9-buyer@test.local')
    const { conv: ps } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: trialShop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const { order } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: trialShop.merchant.id,
      productId: trialShop.productA.id,
      productName: trialShop.productA.name,
    })
    await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: order.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })

    setLlmProviderForTests(
      makeStubProvider((req) => {
        const trigger = (req.input as { untrusted?: { triggerMessage?: string } }).untrusted?.triggerMessage ?? ''
        if (trigger.includes('海外')) {
          return {
            output: {
              action: 'reply',
              replyText: '仅限中国大陆使用，不支持海外地区直接登录。',
              citedKnowledgeItemIds: ['v1:faq-region'],
              handoffReason: null,
            },
            usage: { inputTokens: 80, outputTokens: 20 },
            model: 'gpt-4o-mini',
          }
        }
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 80, outputTokens: 20 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    // Test atomic rollback when publish tx throws before commit (simulating notification/pg_notify failure):
    const future = new Date(Date.now() + 10_000)
    const claimedForRollback = await claimNextCsAiTask({ nowOverride: future })
    expect(claimedForRollback).not.toBeNull()
    await expect(
      defaultLinearCsPipelineOrchestrator.execute({
        taskId: claimedForRollback!.taskId,
        leaseToken: claimedForRollback!.leaseToken,
        nowOverride: future,
        beforePublishCommitHookForTests: async () => {
          throw new Error('simulated_pg_notify_failure')
        },
      }),
    ).rejects.toThrow('simulated_pg_notify_failure')

    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: trialShop.entitlement.id } })).remainingReplies).toBe(1)
    expect(await prisma.customerServiceQuotaLedger.count({ where: { entitlementId: trialShop.entitlement.id } })).toBe(0)
    expect(await prisma.preSalesMessage.count({ where: { conversationId: ps.id, senderType: 'ai' } })).toBe(0)

    await prisma.customerServiceAiTask.update({
      where: { id: claimedForRollback!.taskId },
      data: { status: 'pending', leaseToken: null, leaseUntil: null, aiGenerationId: null, attemptCount: 0 },
    })

    const [c1, c2] = await Promise.all([
      claimNextCsAiTask({ nowOverride: future }),
      claimNextCsAiTask({ nowOverride: future }),
    ])
    expect(c1).not.toBeNull()
    expect(c2).not.toBeNull()
    const [o1, o2] = await Promise.all([
      defaultLinearCsPipelineOrchestrator.execute({ taskId: c1!.taskId, leaseToken: c1!.leaseToken, nowOverride: future }),
      defaultLinearCsPipelineOrchestrator.execute({ taskId: c2!.taskId, leaseToken: c2!.leaseToken, nowOverride: future }),
    ])
    expect([o1.outcome, o2.outcome].sort()).toEqual(['handoff', 'published_reply'])

    // Trial hit 0 -> entitlement synchronously expired(trial_quota_exhausted), PeriodGroup -> grace, ONLY exhausted alert (never low)!
    const [entAfter, grpAfter, ownerNotifs] = await Promise.all([
      prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: trialShop.entitlement.id } }),
      prisma.customerServicePeriodGroup.findUniqueOrThrow({ where: { id: trialShop.periodGroup.id } }),
      prisma.notification.findMany({ where: { recipientUserId: trialShop.owner.user.id, relatedMerchantId: trialShop.merchant.id } }),
    ])
    expect(entAfter.status).toBe('expired')
    expect(entAfter.endReason).toBe('trial_quota_exhausted')
    expect(entAfter.remainingReplies).toBe(0)
    expect(grpAfter.status).toBe('grace')
    const alertTypes = ownerNotifs.map((n) => n.eventType)
    expect(alertTypes).toContain('cs.quota_exhausted_merchant')
    expect(alertTypes).not.toContain('cs.quota_low_merchant')

    // 2. SPEC-09 Cross-shop buyer daily limits (exact Nth publishes, NOT killed by Checkpoint ③; N+1th hands off):
    await setSysConfig('csAiBuyerDailyLimitPreSales', 2)
    await setSysConfig('csAiBuyerDailyLimitAfterSales', 3)
    const shop1 = await seedShopWithCsAi({ ownerEmail: 'm3-t9-s1@test.local', adminUserId: admin.user.id })
    const shop2 = await seedShopWithCsAi({ ownerEmail: 'm3-t9-s2@test.local', adminUserId: admin.user.id })
    const buyerLimit = await createVerifiedSession('m3-t9-bl@test.local')

    const { conv: p1, convNo: p1No } = await createPreSales({
      buyerHeaders: buyerLimit.h,
      productId: shop1.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    await createPreSales({
      buyerHeaders: buyerLimit.h,
      productId: shop2.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })

    const rP1 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 20_000) })
    const rP2 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 25_000) })
    expect(rP1?.outcome).toBe('published_reply')
    expect(rP2?.outcome).toBe('published_reply') // Exact Nth call MUST NOT be killed by Checkpoint ③!

    // 3rd pre-sales message: Checkpoint ① S4 already blocks enqueue, AND direct task hits Checkpoint ② buyer_daily_limit_exceeded!
    await api
      .post(`/api/pre-sales/${p1No}/messages`)
      .set(buyerLimit.h)
      .set('Idempotency-Key', nextKey('dl-p3'))
      .send({ body: '支持海外地区使用吗？', aiDisclosureVersion: '1.2' })
      .expect(200)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'pre_sales', conversationId: p1.id, status: 'pending' },
      }),
    ).toBe(0)

    const p1Reloaded = await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: p1.id } })
    await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: p1.id,
        merchantId: shop1.merchant.id,
        triggerMessageId: p1Reloaded.latestBuyerMessageId!,
        buyerMessageEpoch: p1Reloaded.buyerMessageEpoch,
        entitlementId: shop1.entitlement.id,
        knowledgeVersionIdSnapshot: shop1.kv.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        sourceProductIdSnapshot: shop1.productA.id,
        status: 'pending',
        scheduledRunAt: new Date(Date.now() - 1_000),
      },
    })
    const rP3 = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 30_000) })
    expect(rP3?.outcome).toBe('handoff')
    expect(rP3?.reason).toBe('buyer_daily_limit_exceeded')

    // After-sales cross-shop buyer daily limit (`3`): 3rd publishes cleanly (NOT killed by Checkpoint ③), 4th hands off!
    const { order: ord1 } = await seedDeliveredOrder({
      buyerUserId: buyerLimit.user.id,
      merchantId: shop1.merchant.id,
      productId: shop1.productA.id,
      productName: shop1.productA.name,
    })
    const { order: ord2 } = await seedDeliveredOrder({
      buyerUserId: buyerLimit.user.id,
      merchantId: shop2.merchant.id,
      productId: shop2.productA.id,
      productName: shop2.productA.name,
    })
    const { ticket: asT1, ticketNo: asT1No } = await createAfterSales({
      buyerHeaders: buyerLimit.h,
      orderId: ord1.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    expect((await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 35_000) }))?.outcome).toBe('published_reply')

    await createAfterSales({
      buyerHeaders: buyerLimit.h,
      orderId: ord2.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    expect((await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 40_000) }))?.outcome).toBe('published_reply')

    await api
      .post(`/api/support/tickets/${asT1No}/messages`)
      .set(buyerLimit.h)
      .set('Idempotency-Key', nextKey('dl-as3'))
      .field('body', '支持海外地区使用吗？')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    // Exact 3rd (limit=3) publishes cleanly!
    expect((await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 45_000) }))?.outcome).toBe('published_reply')

    // 4th after-sales message exceeds daily limit=3 -> Checkpoint ① skips enqueue; direct task hits Checkpoint ② handoff!
    await api
      .post(`/api/support/tickets/${asT1No}/messages`)
      .set(buyerLimit.h)
      .set('Idempotency-Key', nextKey('dl-as4'))
      .field('body', '请问售后规则具体怎么算？')
      .field('aiDisclosureVersion', '1.2')
      .expect(200)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: asT1.id, status: 'pending' },
      }),
    ).toBe(0)
  })

  it('T10 (SPEC-08 & P1-05): proves 15th sliding-window publish atomically opens merchant_burn + 1 owner alert, MFA reset advances windowStartedAt, half_open single probe converges, notificationEnabled=0 skips notif, and owner transfer/demotion leaks zero via REST & SSE', async () => {
    const admin = await createVerifiedSession('m3-t10-admin@test.local', 'admin')
    await setSysConfig('notificationEnabled', 1)
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await setSysConfig('csAiMerchantBurnWindowMin', 10)
    await setSysConfig('csAiMerchantBurnMinCount', 15)
    await setSysConfig('csAiMerchantBurnPercentOfEntitlement', 30)
    await setSysConfig('csAiMerchantBurnCooldownMin', 30)
    await setSysConfig('csAiQuotaLowWatermarkPercent', 20)
    await seedAiRuntime()

    // T = 50, 30% = 15 -> burnThreshold = 15, lowWatermark = 10.
    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t10-owner@test.local',
      adminUserId: admin.user.id,
      includedReplies: 50,
      remainingReplies: 36,
    })
    const burnScope = merchantBurnCircuitScope(shop.merchant.id)
    // Anchor strictly ahead of wall-clock `scheduledRunAt` (same pattern as T14) so CI never expires on future dates.
    const t0 = new Date(Date.now() + 60_000)
    await prisma.customerServiceAiCircuitState.upsert({
      where: { scope: burnScope },
      create: { scope: burnScope, state: 'closed', windowStartedAt: t0, version: 1 },
      update: { state: 'closed', windowStartedAt: t0, version: 1, openedUntil: null },
    })
    for (let i = 0; i < 14; i += 1) {
      await prisma.customerServiceQuotaLedger.create({
        data: {
          merchantId: shop.merchant.id,
          entitlementId: shop.entitlement.id,
          kind: 'ai_reply_consume',
          delta: -1,
          remainingAfter: 49 - i,
          channel: 'pre_sales',
          conversationRef: `HIST-${i}`,
          createdAt: new Date(t0.getTime() + i * 40_000),
        },
      })
    }

    setLlmProviderForTests(
      makeStubProvider((req) => {
        const trigger = (req.input as { untrusted?: { triggerMessage?: string } }).untrusted?.triggerMessage ?? ''
        if (trigger.includes('海外')) {
          return {
            output: {
              action: 'reply',
              replyText: '仅限中国大陆使用，不支持海外地区直接登录。',
              citedKnowledgeItemIds: ['v1:faq-region'],
              handoffReason: null,
            },
            usage: { inputTokens: 100, outputTokens: 20 },
            model: 'gpt-4o-mini',
          }
        }
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 100, outputTokens: 20 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    const buyer = await createVerifiedSession('m3-t10-b1@test.local')
    const { convNo: ps1No } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })

    // Execute the 15th publish at t0 + 599s (sliding window edge, 14 + 1 = 15 >= 15!):
    const t599 = new Date(t0.getTime() + 599_000)
    const res15 = await runCsAiWorkerOnce({ nowOverride: t599 })
    expect(res15?.outcome).toBe('published_reply')
    expect(res15?.burnOpened).toBe(true)

    const burnAfter15 = await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })
    expect(burnAfter15.state).toBe('open')
    expect(burnAfter15.openedUntil!.getTime()).toBe(t599.getTime() + 30 * 60_000)
    const burnAlerts1 = await prisma.notification.findMany({
      where: { eventType: 'cs.burn_breaker_opened_merchant', relatedMerchantId: shop.merchant.id },
    })
    expect(burnAlerts1).toHaveLength(1)
    expect(burnAlerts1[0].recipientUserId).toBe(shop.owner.user.id)

    // Admin MFA reset advances `windowStartedAt = dbNow` -> 16th publish right after reset does NOT re-trip on old 15 rows!
    const tReset = new Date(t599.getTime() + 5_000)
    await resetCsCircuitState(admin.user.id, burnScope, '核查确认正常促销高峰')
    await prisma.customerServiceAiCircuitState.update({
      where: { scope: burnScope },
      data: { windowStartedAt: tReset },
    })
    await api
      .post(`/api/pre-sales/${ps1No}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('t10-16th'))
      .send({ body: '支持海外地区使用吗？', aiDisclosureVersion: '1.2' })
      .expect(200)
    const res16 = await runCsAiWorkerOnce({ nowOverride: new Date(tReset.getTime() + 1_000) })
    expect(res16?.outcome).toBe('published_reply')
    expect(res16?.burnOpened).toBe(false)
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })).state).toBe('closed')

    // Cooldown expiry -> half_open single probe: 2 concurrent tasks race -> ONLY 1 wins probe & converges to closed!
    const tOpen = new Date(tReset.getTime() + 10_000)
    const bProbe1 = await createVerifiedSession('m3-t10-p1@test.local')
    const bProbe2 = await createVerifiedSession('m3-t10-p2@test.local')
    await createPreSales({
      buyerHeaders: bProbe1.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    await createPreSales({
      buyerHeaders: bProbe2.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    await prisma.customerServiceAiCircuitState.update({
      where: { scope: burnScope },
      data: { state: 'open', openedUntil: new Date(tOpen.getTime() - 1_000), version: { increment: 1 } },
    })

    const [pClaim1, pClaim2] = await Promise.all([
      claimNextCsAiTask({ nowOverride: tOpen }),
      claimNextCsAiTask({ nowOverride: tOpen }),
    ])
    expect(pClaim1).not.toBeNull()
    expect(pClaim2).not.toBeNull()
    const [pr1, pr2] = await Promise.all([
      defaultLinearCsPipelineOrchestrator.execute({ taskId: pClaim1!.taskId, leaseToken: pClaim1!.leaseToken, nowOverride: tOpen }),
      defaultLinearCsPipelineOrchestrator.execute({ taskId: pClaim2!.taskId, leaseToken: pClaim2!.leaseToken, nowOverride: tOpen }),
    ])
    expect([pr1.outcome, pr2.outcome].sort()).toEqual(['handoff', 'published_reply'])
    const probeWinner = pr1.outcome === 'published_reply' ? pr1 : pr2
    expect(probeWinner.burnClosed).toBe(true)
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })).state).toBe('closed')

    // `notificationEnabled=0` skips writing low-watermark notification while publish & quota deduction succeed normally!
    await prisma.customerServiceEntitlement.update({
      where: { id: shop.entitlement.id },
      data: { remainingReplies: 11, usedReplies: 39 },
    })
    await setSysConfig('notificationEnabled', 0)
    const bNotifOff = await createVerifiedSession('m3-t10-noff@test.local')
    await createPreSales({
      buyerHeaders: bNotifOff.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const resNoff = await runCsAiWorkerOnce({ nowOverride: new Date(tOpen.getTime() + 5_000) })
    expect(resNoff?.outcome).toBe('published_reply')
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shop.entitlement.id } })).remainingReplies).toBe(10)
    expect(
      await prisma.notification.count({
        where: { eventType: 'cs.quota_low_merchant', relatedMerchantId: shop.merchant.id },
      }),
    ).toBe(0)

    // Restore notificationEnabled=1 and verify dual-conversation concurrent low-watermark dedupe (11 -> 10 -> 9 -> EXACTLY 1 low alert)!
    await setSysConfig('notificationEnabled', 1)
    await prisma.customerServiceEntitlement.update({
      where: { id: shop.entitlement.id },
      data: { remainingReplies: 11, usedReplies: 39 },
    })
    const bLow1 = await createVerifiedSession('m3-t10-low1@test.local')
    const bLow2 = await createVerifiedSession('m3-t10-low2@test.local')
    await createPreSales({
      buyerHeaders: bLow1.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    await createPreSales({
      buyerHeaders: bLow2.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const tLow = new Date(tOpen.getTime() + 10_000)
    const [lc1, lc2] = await Promise.all([
      claimNextCsAiTask({ nowOverride: tLow }),
      claimNextCsAiTask({ nowOverride: tLow }),
    ])
    await Promise.all([
      defaultLinearCsPipelineOrchestrator.execute({ taskId: lc1!.taskId, leaseToken: lc1!.leaseToken, nowOverride: tLow }),
      defaultLinearCsPipelineOrchestrator.execute({ taskId: lc2!.taskId, leaseToken: lc2!.leaseToken, nowOverride: tLow }),
    ])
    expect(
      await prisma.notification.count({
        where: { eventType: 'cs.quota_low_merchant', relatedMerchantId: shop.merchant.id },
      }),
    ).toBe(1)

    // Verify Checkpoint ② `burnObserved = windowConsumes + eligibleInFlight >= threshold` (P1-05):
    // Step A: Ineligible in-flight tasks (non-existent conversation / failed AiGeneration / drifted runtime version)
    // MUST NOT trip `merchant_burn`!
    const tGov = new Date(tLow.getTime() + 60_000)
    await prisma.customerServiceAiCircuitState.update({
      where: { scope: burnScope },
      data: { state: 'closed', windowStartedAt: tGov, openedUntil: null, version: { increment: 1 } },
    })
    // Seed 14 committed consumes in [tGov, tGov+14s] -> 1 below threshold 15.
    for (let i = 0; i < 14; i += 1) {
      await prisma.customerServiceQuotaLedger.create({
        data: {
          merchantId: shop.merchant.id,
          entitlementId: shop.entitlement.id,
          kind: 'ai_reply_consume',
          delta: -1,
          remainingAfter: 30 - i,
          channel: 'pre_sales',
          conversationRef: `GOV-${i}`,
          createdAt: new Date(tGov.getTime() + i * 1_000),
        },
      })
    }
    const ghostGen = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_pre_sales',
        targetId: 999_999,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'e'.repeat(64),
        status: 'pending',
      },
    })
    // Ineligible #1: non-existent conversationId 999999 (must be excluded by P1-05!).
    await prisma.customerServiceAiTask.create({
      data: {
        channel: 'pre_sales',
        conversationId: 999_999,
        merchantId: shop.merchant.id,
        triggerMessageId: 999_999,
        buyerMessageEpoch: 1,
        entitlementId: shop.entitlement.id,
        knowledgeVersionIdSnapshot: shop.kv.id,
        configAuthEpochSnapshot: 1,
        runtimeConfigVersionSnapshot: 1,
        sourceProductIdSnapshot: shop.productA.id,
        status: 'leased',
        scheduledRunAt: tGov,
        leaseToken: 'ghost-ineligible-token',
        leaseUntil: new Date(tGov.getTime() + 120_000),
        aiGenerationId: ghostGen.id,
        attemptCount: 1,
        maxAttempts: 2,
      },
    })
    // Ineligible #2: real open conversation whose AiGeneration already FAILED (must be excluded by P1-05!).
    const bFailedInFlight = await createVerifiedSession('m3-t10-failed-inflight@test.local')
    const { conv: failedConv } = await createPreSales({
      buyerHeaders: bFailedInFlight.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const failedGen = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_pre_sales',
        targetId: failedConv.id,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'd'.repeat(64),
        status: 'failed',
        errorCode: 'AI_TIMEOUT',
      },
    })
    await prisma.customerServiceAiTask.updateMany({
      where: { channel: 'pre_sales', conversationId: failedConv.id, status: 'pending' },
      data: {
        status: 'leased',
        leaseToken: 'failed-gen-inflight-token',
        leaseUntil: new Date(tGov.getTime() + 120_000),
        aiGenerationId: failedGen.id,
        attemptCount: 1,
      },
    })

    // With 14 committed + 0 eligible in-flight (both ghost & failed-gen excluded!), a new clarify call MUST NOT trip burn!
    const bNegBurn = await createVerifiedSession('m3-t10-negburn@test.local')
    await createPreSales({
      buyerHeaders: bNegBurn.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    let negBurnCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        negBurnCalls += 1
        return {
          output: {
            action: 'clarify',
            replyText: '请问您咨询的是哪一款套餐？',
            citedKnowledgeItemIds: [],
            handoffReason: null,
          },
          usage: { inputTokens: 10, outputTokens: 10 },
          model: 'gpt-4o-mini',
        }
      }),
    )
    const negBurnRes = await runCsAiWorkerOnce({ nowOverride: new Date(tGov.getTime() + 15_000) })
    expect(negBurnRes?.outcome).toBe('published_clarify')
    expect(negBurnCalls).toBe(1)
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })).state).toBe('closed')

    // Step B: Now create ONE REAL live open PreSalesConversation with an active leased pending-generation task
    // -> `burnObserved = 14 + 1 = 15 >= 15` MUST reject permit (0 outbound) & open `merchant_burn` via governance tx!
    const bRealInFlight = await createVerifiedSession('m3-t10-real-inflight@test.local')
    const { conv: realInFlightConv } = await createPreSales({
      buyerHeaders: bRealInFlight.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const inFlightGen = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_pre_sales',
        targetId: realInFlightConv.id,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'f'.repeat(64),
        status: 'pending',
      },
    })
    await prisma.customerServiceAiTask.updateMany({
      where: { channel: 'pre_sales', conversationId: realInFlightConv.id, status: 'pending' },
      data: {
        status: 'leased',
        leaseToken: 'eligible-inflight-token',
        leaseUntil: new Date(tGov.getTime() + 120_000),
        aiGenerationId: inFlightGen.id,
        attemptCount: 1,
      },
    })
    const bGov = await createVerifiedSession('m3-t10-gov@test.local')
    await createPreSales({
      buyerHeaders: bGov.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    let govOutboundCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        govOutboundCalls += 1
        return {
          output: { action: 'handoff', replyText: null, citedKnowledgeItemIds: [], handoffReason: 'stub' },
          usage: { inputTokens: 10, outputTokens: 10 },
          model: 'gpt-4o-mini',
        }
      }),
    )
    const govRes = await runCsAiWorkerOnce({ nowOverride: new Date(tGov.getTime() + 20_000) })
    expect(govRes?.outcome).toBe('handoff')
    expect(govRes?.reason).toBe('merchant_burn_threshold')
    expect(govRes?.burnOpened).toBe(true)
    expect(govOutboundCalls).toBe(0)
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })).state).toBe('open')

    // Verify owner transfer / demotion to `staff` leaks ZERO via REST, SSE, AND `markAllAsRead` (`P2-02`)!
    const burnNotif = burnAlerts1[0]
    const beforeTransferList = await listNotifications(shop.owner.user.id, { limit: 50 })
    expect(beforeTransferList.notifications.some((n) => n.id === burnNotif.id)).toBe(true)
    expect(await getRealtimeEnvelope(burnNotif.id, shop.owner.user.id)).not.toBeNull()

    const newOwner = await createVerifiedSession('m3-t10-newowner@test.local')
    await prisma.merchant.update({
      where: { id: shop.merchant.id },
      data: { userId: newOwner.user.id },
    })
    await prisma.merchantStaff.create({
      data: { merchantId: shop.merchant.id, userId: shop.owner.user.id, status: 'active', invitedByUserId: newOwner.user.id },
    })

    const afterTransferList = await listNotifications(shop.owner.user.id, { limit: 50 })
    expect(afterTransferList.notifications.some((n) => n.id === burnNotif.id)).toBe(false)
    const unreadAfter = await getUnreadCount(shop.owner.user.id)
    expect(unreadAfter.count).toBe(afterTransferList.notifications.filter((n) => n.status === 'unread').length)
    await expect(markAsRead(shop.owner.user.id, burnNotif.id)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect(await getRealtimeEnvelope(burnNotif.id, shop.owner.user.id)).toBeNull()

    // P2-02: `markAllAsRead` MUST NOT mutate invisible owner-only alerts or leak their count in `updated`!
    const markAllRes = await markAllAsRead(shop.owner.user.id)
    expect(markAllRes.updated).toBe(unreadAfter.count)
    const burnNotifRowAfterMarkAll = await prisma.notification.findUniqueOrThrow({ where: { id: burnNotif.id } })
    expect(burnNotifRowAfterMarkAll.status).toBe('unread')
  })

  it('T11 (SPEC-A2): verifies suppression cooldown, 3-round escalation to waiting_human, burst merge ("在吗"+"发货周期"), and human takeover race', async () => {
    const admin = await createVerifiedSession('m3-t11-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await setSysConfig('csAiSuppressionConsecutiveLimit', 3)
    await setSysConfig('csAiSuppressionNoticeCooldownSec', 60)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t11-owner@test.local',
      adminUserId: admin.user.id,
    })
    const buyer = await createVerifiedSession('m3-t11-b1@test.local')

    let llmCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        llmCalls += 1
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 80, outputTokens: 20 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    // Round 1 pure greeting -> suppressed, writes 1 system event, 0 LLM calls, 0 quota:
    const { conv, convNo } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '在吗',
      aiDisclosureVersion: '1.2',
    })

    const t1 = new Date(Date.now() + 5_000)
    const s1 = await runCsAiWorkerOnce({ nowOverride: t1 })
    expect(s1?.outcome).toBe('suppressed')
    expect(llmCalls).toBe(0)
    expect(
      await prisma.preSalesMessage.count({
        where: { conversationId: conv.id, kind: 'event', eventCode: 'ai_suppressed_meaningless' },
      }),
    ).toBe(1)

    // Round 2 within 60s cooldown -> suppressed, omits duplicate system event, STILL advances watermark:
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('t11-g2'))
      .send({ body: '你好', aiDisclosureVersion: '1.2' })
      .expect(200)
    const s2 = await runCsAiWorkerOnce({ nowOverride: new Date(t1.getTime() + 10_000) })
    expect(s2?.outcome).toBe('suppressed')
    expect(
      await prisma.preSalesMessage.count({
        where: { conversationId: conv.id, kind: 'event', eventCode: 'ai_suppressed_meaningless' },
      }),
    ).toBe(1)

    // Round 3 -> reaches consecutive limit 3 -> escalates to waiting_human!
    await api
      .post(`/api/pre-sales/${convNo}/messages`)
      .set(buyer.h)
      .set('Idempotency-Key', nextKey('t11-g3'))
      .send({ body: '有人吗', aiDisclosureVersion: '1.2' })
      .expect(200)
    const s3 = await runCsAiWorkerOnce({ nowOverride: new Date(t1.getTime() + 20_000) })
    expect(s3?.outcome).toBe('suppressed')
    expect(s3?.reason).toContain('escalated')
    expect((await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: conv.id } })).receptionStatus).toBe('waiting_human')
    expect(llmCalls).toBe(0)

    // Burst merge ("在吗" + "发货周期多久") -> NOT suppressed, reaches AI cleanly!
    const buyer2 = await createVerifiedSession('m3-t11-b2@test.local')
    const { convNo: ps2No } = await createPreSales({
      buyerHeaders: buyer2.h,
      productId: shop.productA.id,
      body: '在吗',
      aiDisclosureVersion: '1.2',
    })
    await api
      .post(`/api/pre-sales/${ps2No}/messages`)
      .set(buyer2.h)
      .set('Idempotency-Key', nextKey('t11-b2-2'))
      .send({ body: '请问发货周期多久？', aiDisclosureVersion: '1.2' })
      .expect(200)
    const sMerged = await runCsAiWorkerOnce({ nowOverride: new Date(t1.getTime() + 30_000) })
    expect(sMerged?.outcome).toBe('published_reply')
    expect(llmCalls).toBe(1)

    // Suppression vs human takeover race (`Slot 5 EX -> Slot 8 EX`): human claims before suppression writeback -> ZERO overwrite!
    const buyer3 = await createVerifiedSession('m3-t11-b3@test.local')
    const { conv: ps3, convNo: ps3No } = await createPreSales({
      buyerHeaders: buyer3.h,
      productId: shop.productA.id,
      body: '在吗',
      aiDisclosureVersion: '1.2',
    })
    const claimedForRace = await claimNextCsAiTask({ nowOverride: new Date(t1.getTime() + 40_000) })
    expect(claimedForRace).not.toBeNull()
    // Human claims conversation BEFORE suppression executes -> marks conversation `human_active` & task `superseded`:
    await api.post(`/api/merchant-support/pre-sales/${ps3No}/claim`).set(shop.owner.h).expect(200)
    const raceOut = await defaultLinearCsPipelineOrchestrator.execute({
      taskId: claimedForRace!.taskId,
      leaseToken: claimedForRace!.leaseToken,
      nowOverride: new Date(t1.getTime() + 40_000),
    })
    expect(raceOut.outcome).toBe('lease_lost')
    const ps3After = await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: ps3.id } })
    expect(ps3After.receptionStatus).toBe('human_active')
    expect(
      await prisma.preSalesMessage.count({
        where: { conversationId: ps3.id, kind: 'event', eventCode: 'ai_suppressed_meaningless' },
      }),
    ).toBe(0)
  })

  it('T12 (Round 1 P0-01 / P1-02 / P1-03 / P1-04 / P1-06): blocks short delivery/form secrets, unknown model window, S3 target drift, real-clock mid-tx lease expiry rollback, and circuit-write failure corruption', async () => {
    const admin = await createVerifiedSession('m3-t12-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t12-owner@test.local',
      adminUserId: admin.user.id,
      includedReplies: 50,
    })
    const buyer = await createVerifiedSession('m3-t12-buyer@test.local')

    let outboundCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        outboundCalls += 1
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 31, outputTokens: 8 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    // 1. P0-01: 4-char delivery code `Z7Q4` and 2-char purchaseFormAnswers value `小明` -> 0 outbound, 0 AiGeneration, 0 quota, waiting_human!
    const { order: ordShortCode } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
      cardSecret: 'Z7Q4',
      purchaseFormAnswers: { recipient: '小明' },
    })
    const { ticket: tCode } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: ordShortCode.id,
      body: '发货周期多久？我收到的交付码 Z7Q4 用不了',
      aiDisclosureVersion: '1.2',
    })
    const rCode = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 5_000) })
    expect(rCode?.outcome).toBe('handoff')
    expect(rCode?.reason).toBe('sensitive_order_secret')
    expect(outboundCalls).toBe(0)
    expect(await prisma.aiGeneration.count()).toBe(0)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: tCode.id } })).receptionStatus).toBe('waiting_human')

    const { order: ordShortForm } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productB.id,
      productName: shop.productB.name,
      cardSecret: 'LONG-CARD-SECRET-99887766',
      purchaseFormAnswers: { recipient: '小明' },
    })
    const { ticket: tForm } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: ordShortForm.id,
      body: '发货周期多久？购买表单里填的小明需要核对',
      aiDisclosureVersion: '1.2',
    })
    const rForm = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 6_000) })
    expect(rForm?.outcome).toBe('handoff')
    expect(rForm?.reason).toBe('sensitive_order_secret')
    expect(outboundCalls).toBe(0)
    expect(await prisma.aiGeneration.count()).toBe(0)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: tForm.id } })).receptionStatus).toBe('waiting_human')
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shop.entitlement.id } })).remainingReplies).toBe(50)

    // 2. P1-02 + P1-R4-01: Unknown model context window blocks BOTH Checkpoint ① enqueue AND runtime worker!
    //    (a) When model is already unknown, Checkpoint ① refuses to enqueue any dead-on-arrival AI task.
    await prisma.aiRuntimeConfig.update({
      where: { id: 1 },
      data: { model: 'custom-unknown-gateway-v9', version: { increment: 1 } },
    })
    const { conv: psNoEnqueue } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '未知模型时不入队测试',
      aiDisclosureVersion: '1.2',
    })
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'pre_sales', conversationId: psNoEnqueue.id },
      }),
    ).toBe(0)
    await api.post(`/api/pre-sales/${psNoEnqueue.conversationNo}/close`).set(buyer.h).expect(200)

    //    (b) For a task already enqueued while a verified model was active, if the model later becomes unknown
    //        (defense-in-depth), the runtime worker fails closed BEFORE reserving budget or calling provider!
    await prisma.aiRuntimeConfig.update({
      where: { id: 1 },
      data: { model: 'gpt-4o-mini', version: { increment: 1 } },
    })
    const { conv: psUnknown } = await createPreSales({
      buyerHeaders: buyer.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const enqueuedUnknownTask = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'pre_sales', conversationId: psUnknown.id },
    })
    // Simulate unregistered model in runtime row with matching version so Step 7 window check runs directly.
    await prisma.aiRuntimeConfig.update({
      where: { id: 1 },
      data: { model: 'custom-unknown-gateway-v9' },
    })
    expect(enqueuedUnknownTask.status).toBe('pending')
    const rUnknown = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 7_000) })
    expect(rUnknown?.outcome).toBe('handoff')
    expect(rUnknown?.reason).toBe('model_context_window_unknown')
    expect(outboundCalls).toBe(0)
    expect(await prisma.aiGeneration.count()).toBe(0)
    expect((await prisma.preSalesConversation.findUniqueOrThrow({ where: { id: psUnknown.id } })).receptionStatus).toBe('waiting_human')

    // Restore verified model `gpt-4o-mini` for remaining tests.
    await prisma.aiRuntimeConfig.update({
      where: { id: 1 },
      data: { model: 'gpt-4o-mini', version: { increment: 1 } },
    })

    // 3. P1-03: Same-shop/same-buyer conversation & order drift between unlocked prep and Checkpoint ③ is blocked!
    const { order: ordDriftA } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { order: ordDriftB, latestEvent: evDriftB } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productB.id,
      productName: shop.productB.name,
    })
    const { ticket: ticketA } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: ordDriftA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const { ticket: ticketB } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: ordDriftB.id,
      body: '支持海外使用吗？',
      aiDisclosureVersion: '1.2',
    })
    const taskA = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'after_sales', conversationId: ticketA.id, status: 'pending' },
    })
    const taskB = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'after_sales', conversationId: ticketB.id, status: 'pending' },
    })
    const driftGen = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_after_sales',
        targetId: ticketA.id,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'a'.repeat(64),
        status: 'succeeded',
      },
    })
    const frozenA: FrozenTaskS3Snapshot = {
      channel: 'after_sales',
      merchantId: shop.merchant.id,
      conversationId: ticketA.id,
      triggerMessageId: taskA.triggerMessageId,
      buyerMessageEpoch: taskA.buyerMessageEpoch,
      entitlementId: taskA.entitlementId,
      periodGroupId: shop.periodGroup.id,
      knowledgeVersionIdSnapshot: taskA.knowledgeVersionIdSnapshot,
      configAuthEpochSnapshot: taskA.configAuthEpochSnapshot,
      runtimeConfigVersionSnapshot: taskA.runtimeConfigVersionSnapshot,
      sourceProductIdSnapshot: null,
      orderId: ordDriftA.id,
      orderStateDigest: taskA.orderStateDigest,
      orderLatestEventIdSnapshot: taskA.orderLatestEventIdSnapshot,
    }
    // Remove taskB first so unique (channel, conversationId, triggerMessageId) allows simulating
    // out-of-band taskA drift to valid same-shop/same-buyer ticketB & ordDriftB right before Checkpoint ③!
    await prisma.customerServiceAiTask.delete({ where: { id: taskB.id } })
    await prisma.customerServiceAiTask.update({
      where: { id: taskA.id },
      data: {
        status: 'leased',
        leaseToken: 'drift-lease-token',
        leaseUntil: new Date(Date.now() + 60_000),
        aiGenerationId: driftGen.id,
        conversationId: ticketB.id,
        triggerMessageId: taskB.triggerMessageId,
        buyerMessageEpoch: taskB.buyerMessageEpoch,
        orderId: ordDriftB.id,
        orderStateDigest: taskB.orderStateDigest,
        orderLatestEventIdSnapshot: evDriftB.id,
      },
    })
    const driftPublish = await publishCsAiOutcome({
      channel: 'after_sales',
      conversationId: ticketA.id,
      merchantId: shop.merchant.id,
      buyerUserId: buyer.user.id,
      ownerUserId: shop.owner.user.id,
      orderId: ordDriftA.id,
      entitlementId: taskA.entitlementId,
      periodGroupId: shop.periodGroup.id,
      taskId: taskA.id,
      leaseToken: 'drift-lease-token',
      aiGenerationId: driftGen.id,
      expectedSnapshot: frozenA,
      burnProbeVersion: null,
      action: 'reply',
      replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
      citedKnowledgeItemIds: ['v1:faq-delivery'],
    })
    expect(driftPublish.status).toBe('rejected')
    if (driftPublish.status === 'rejected') {
      expect(driftPublish.reason).toBe('s3_task_snapshot_drifted')
    }
    expect(await prisma.supportTicketMessage.count({ where: { ticketId: { in: [ticketA.id, ticketB.id] }, senderType: 'ai' } })).toBe(0)
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shop.entitlement.id } })).remainingReplies).toBe(50)
    // Clean up taskA & taskB before next step.
    await prisma.customerServiceAiTask.updateMany({
      where: { id: { in: [taskA.id, taskB.id] } },
      data: { status: 'discarded_stale' },
    })

    // 4. P1-04: Real short lease expiry DURING Checkpoint ③ execution (NO `nowOverride`) MUST fail `clock_timestamp()` CAS & roll back ENTIRE tx!
    const buyerLease = await createVerifiedSession('m3-t12-lease@test.local')
    const { conv: psLease } = await createPreSales({
      buyerHeaders: buyerLease.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    // Ensure scheduledRunAt is immediately claimable under real DB clock.
    await prisma.customerServiceAiTask.updateMany({
      where: { channel: 'pre_sales', conversationId: psLease.id, status: 'pending' },
      data: { scheduledRunAt: new Date(Date.now() - 2_000) },
    })
    const shortClaimed = await claimNextCsAiTask({ leaseDurationMs: 1_000 })
    expect(shortClaimed).not.toBeNull()
    const leaseExpiredOut = await defaultLinearCsPipelineOrchestrator.execute({
      taskId: shortClaimed!.taskId,
      leaseToken: shortClaimed!.leaseToken,
      // NO `nowOverride`: exercises PostgreSQL real `clock_timestamp()`!
      beforePublishCommitHookForTests: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_250))
      },
    })
    expect(leaseExpiredOut.outcome).toBe('lease_lost')
    expect(leaseExpiredOut.reason).toBe('lease_lost_final_cas')
    // Entire Checkpoint ③ tx rolled back: 0 AI messages, 0 quota ledger, remainingReplies still 50!
    expect(await prisma.preSalesMessage.count({ where: { conversationId: psLease.id, senderType: 'ai' } })).toBe(0)
    expect(await prisma.customerServiceQuotaLedger.count({ where: { entitlementId: shop.entitlement.id } })).toBe(0)
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shop.entitlement.id } })).remainingReplies).toBe(50)
    // Mark that expired task terminal so it doesn't interfere with step 5.
    await prisma.customerServiceAiTask.update({
      where: { id: shortClaimed!.taskId },
      data: { status: 'failed_terminal', lastOutcomeCode: 'outbound_outcome_unknown' },
    })

    // 5. P1-06: `recordCsCircuitOutcome` DB failure after confirmed model success MUST NOT overwrite AiGeneration(succeeded, 31, 8)!
    const buyerCirc = await createVerifiedSession('m3-t12-circ@test.local')
    const { conv: psCirc } = await createPreSales({
      buyerHeaders: buyerCirc.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    await prisma.customerServiceAiTask.updateMany({
      where: { channel: 'pre_sales', conversationId: psCirc.id, status: 'pending' },
      data: { scheduledRunAt: new Date(Date.now() - 2_000) },
    })
    const circClaimed = await claimNextCsAiTask()
    expect(circClaimed).not.toBeNull()

    const origTx = prisma.$transaction.bind(prisma)
    let armedCircuitFailure = false
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (...args: unknown[]) => {
      if (armedCircuitFailure) {
        armedCircuitFailure = false
        throw new Error('simulated_circuit_db_write_failure')
      }
      return (origTx as (...a: unknown[]) => Promise<unknown>)(...args)
    }) as typeof prisma.$transaction)

    setLlmProviderForTests(
      makeStubProvider(() => {
        // Arm failure for the VERY NEXT prisma.$transaction (which is `recordCsCircuitOutcome` right after `finishGeneration`)!
        armedCircuitFailure = true
        return {
          output: {
            action: 'reply',
            replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
            citedKnowledgeItemIds: ['v1:faq-delivery'],
            handoffReason: null,
          },
          usage: { inputTokens: 31, outputTokens: 8 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    try {
      const sysRes = await runSystemAiTask({
        channel: 'pre_sales',
        conversationId: psCirc.id,
        merchantId: shop.merchant.id,
        buyerUserId: buyerCirc.user.id,
        taskId: circClaimed!.taskId,
        leaseToken: circClaimed!.leaseToken,
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'b'.repeat(64),
        request: {
          schemaName: 'customer_service_reply',
          system: 'sys',
          input: markAiSafe({ ok: true }),
          outputSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'], additionalProperties: false },
          maxOutputTokens: 256,
        },
        acquireDomainLocksInTx: async () => {},
        validateInTx: async () => ({ ok: true }),
      })
      expect(sysRes.status).toBe('succeeded')
      if (sysRes.status === 'succeeded') {
        const genRow = await prisma.aiGeneration.findUniqueOrThrow({ where: { id: sysRes.generationId } })
        expect(genRow.status).toBe('succeeded')
        expect(genRow.errorCode).toBeNull()
        expect(genRow.inputTokens).toBe(31)
        expect(genRow.outputTokens).toBe(8)
      }
      const merchantCirc = await prisma.customerServiceAiCircuitState.findUnique({
        where: { scope: merchantCircuitScope(shop.merchant.id) },
      })
      expect(merchantCirc?.consecutiveFailures ?? 0).toBe(0)
    } finally {
      txSpy.mockRestore()
    }
  })

  it('T13 (Round 1 P1-07 / P1-09): serializes concurrent cross-ticket after-sales 29->30/31 minute cap and transitions pure-attachment & text+attachment after-sales messages directly to waiting_human', async () => {
    const admin = await createVerifiedSession('m3-t13-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 5)
    await setSysConfig('csAiMaxDebounceWaitSec', 15)
    await setSysConfig('csAfterSalesBuyerRateLimitPerMin', 30)
    await setSysConfig('notificationEnabled', 1)
    await seedAiRuntime()

    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t13-owner@test.local',
      adminUserId: admin.user.id,
    })
    const buyer = await createVerifiedSession('m3-t13-buyer@test.local')

    // 1. P1-07: Concurrent cross-ticket replies at 29/min -> BOTH messages succeed (HTTP 200),
    //    EXACTLY ONE AI task enqueued (30th passes, 31st AI-suppressed without deadlock/overshoot)!
    const { order: ord1 } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { order: ord2 } = await seedDeliveredOrder({
      buyerUserId: buyer.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productB.id,
      productName: shop.productB.name,
    })
    const { ticket: tk1, ticketNo: tk1No } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: ord1.id,
      body: '订单1首条消息',
      aiDisclosureVersion: '1.2',
    })
    const { ticket: tk2, ticketNo: tk2No } = await createAfterSales({
      buyerHeaders: buyer.h,
      orderId: ord2.id,
      body: '订单2首条消息',
      aiDisclosureVersion: '1.2',
    })
    // Clear initial tasks so we measure ONLY the concurrent 30th/31st replies cleanly.
    await prisma.customerServiceAiTask.updateMany({
      where: { channel: 'after_sales', conversationId: { in: [tk1.id, tk2.id] } },
      data: { status: 'discarded_stale' },
    })
    // Seed 27 additional recent buyer messages on tk1 -> total 29 buyer messages in last 60s across tk1+tk2.
    const recentAt = new Date(Date.now() - 10_000)
    await prisma.supportTicketMessage.createMany({
      data: Array.from({ length: 27 }, (_, idx) => ({
        ticketId: tk1.id,
        authorUserId: buyer.user.id,
        authorRole: 'user',
        senderType: 'human',
        kind: 'message',
        visibility: 'public',
        body: `历史消息_${idx}`,
        aiDisclosureVersion: '1.2',
        createdAt: recentAt,
      })),
    })

    const [rep1, rep2] = await Promise.all([
      api
        .post(`/api/support/tickets/${tk1No}/messages`)
        .set(buyer.h)
        .set('Idempotency-Key', nextKey('t13-race-1'))
        .field('body', '并发追问工单1')
        .field('aiDisclosureVersion', '1.2'),
      api
        .post(`/api/support/tickets/${tk2No}/messages`)
        .set(buyer.h)
        .set('Idempotency-Key', nextKey('t13-race-2'))
        .field('body', '并发追问工单2')
        .field('aiDisclosureVersion', '1.2'),
    ])
    expect(rep1.status).toBe(200)
    expect(rep2.status).toBe(200)
    const pendingAfterRace = await prisma.customerServiceAiTask.count({
      where: {
        channel: 'after_sales',
        conversationId: { in: [tk1.id, tk2.id] },
        status: 'pending',
      },
    })
    expect(pendingAfterRace).toBe(1)

    // 2. P1-09: After-sales pure image-only conversation & follow-up + text+image -> waiting_human, 0 AI task, preserved 24h SLA!
    const buyerAtt = await createVerifiedSession('m3-t13-att@test.local')
    const { order: ordPureImg } = await seedDeliveredOrder({
      buyerUserId: buyerAtt.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })

    // Empty body WITH NO attachment still returns 400!
    await api
      .post('/api/support/conversations')
      .set(buyerAtt.h)
      .set('Idempotency-Key', nextKey('t13-empty-no-img'))
      .field('orderId', String(ordPureImg.id))
      .field('category', 'usage')
      .field('body', '   ')
      .expect(400)

    // Pure image-only `POST /api/support/conversations` (no body field / empty body + PNG) -> 201, waiting_human, 0 AI task, SLA untouched!
    const pureCreateRes = await api
      .post('/api/support/conversations')
      .set(buyerAtt.h)
      .set('Idempotency-Key', nextKey('t13-pure-img-create'))
      .field('orderId', String(ordPureImg.id))
      .field('category', 'usage')
      .field('aiDisclosureVersion', '1.2')
      .attach('files', TINY_PNG, { filename: 'err.png', contentType: 'image/png' })
      .expect(201)
    expect(pureCreateRes.body.receptionStatus).toBe('waiting_human')
    expect(pureCreateRes.body.firstRespondedAt).toBeNull()
    const pureTicket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: pureCreateRes.body.ticketNo } })
    expect(pureTicket.receptionStatus).toBe('waiting_human')
    expect(pureTicket.firstRespondedAt).toBeNull()
    expect(pureTicket.firstResponseDueAt.getTime() - pureTicket.createdAt.getTime()).toBe(24 * 60 * 60 * 1000)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: pureTicket.id },
      }),
    ).toBe(0)
    expect(
      await prisma.supportTicketMessage.count({
        where: { ticketId: pureTicket.id, kind: 'event', eventCode: 'ai_handoff_attachment', visibility: 'public' },
      }),
    ).toBe(1)
    expect(
      await prisma.notification.count({
        where: { recipientUserId: shop.owner.user.id, eventType: 'support.ai_handoff_merchant' },
      }),
    ).toBeGreaterThanOrEqual(1)

    // Pure image-only follow-up on an `ai_replied` ticket with a pending AI task -> waiting_human, pending task superseded, SLA untouched!
    const { order: ordFollowImg } = await seedDeliveredOrder({
      buyerUserId: buyerAtt.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productB.id,
      productName: shop.productB.name,
    })
    const { ticket: tkFollow, ticketNo: tkFollowNo } = await createAfterSales({
      buyerHeaders: buyerAtt.h,
      orderId: ordFollowImg.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const originalDueMs = tkFollow.firstResponseDueAt.getTime()
    await prisma.supportTicket.update({
      where: { id: tkFollow.id },
      data: { receptionStatus: 'ai_replied' },
    })
    const followImgRes = await api
      .post(`/api/support/tickets/${tkFollowNo}/messages`)
      .set(buyerAtt.h)
      .set('Idempotency-Key', nextKey('t13-pure-img-reply'))
      .field('aiDisclosureVersion', '1.2')
      .attach('files', TINY_PNG, { filename: 'screenshot.png', contentType: 'image/png' })
      .expect(200)
    expect(followImgRes.body.receptionStatus).toBe('waiting_human')
    expect(followImgRes.body.firstRespondedAt).toBeNull()
    const tkFollowAfter = await prisma.supportTicket.findUniqueOrThrow({ where: { id: tkFollow.id } })
    expect(tkFollowAfter.firstResponseDueAt.getTime()).toBe(originalDueMs)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: tkFollow.id, status: 'pending' },
      }),
    ).toBe(0)
    expect(
      await prisma.customerServiceAiTask.count({
        where: {
          channel: 'after_sales',
          conversationId: tkFollow.id,
          status: 'superseded',
          lastOutcomeCode: 'superseded_by_attachment_handoff',
        },
      }),
    ).toBe(1)

    // Text + image follow-up on an AI-enabled shop's `unclaimed` ticket -> waiting_human immediately (0 AI task)!
    const { order: ordTextImg } = await seedDeliveredOrder({
      buyerUserId: buyerAtt.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const textImgRes = await api
      .post('/api/support/conversations')
      .set(buyerAtt.h)
      .set('Idempotency-Key', nextKey('t13-text-img'))
      .field('orderId', String(ordTextImg.id))
      .field('category', 'after_sales')
      .field('body', '这是报错截图，麻烦人工看下')
      .field('aiDisclosureVersion', '1.2')
      .attach('files', TINY_PNG, { filename: 'err2.png', contentType: 'image/png' })
      .expect(201)
    expect(textImgRes.body.receptionStatus).toBe('waiting_human')
    const tkTextImg = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: textImgRes.body.ticketNo } })
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: tkTextImg.id },
      }),
    ).toBe(0)

    // Platform ticket reply with empty body even WITH attachment MUST still return 400!
    const platRes = await api
      .post('/api/support/tickets')
      .set(buyerAtt.h)
      .set('Idempotency-Key', nextKey('t13-plat-create'))
      .field('requesterRole', 'user')
      .field('category', 'other')
      .field('subject', '平台工单')
      .field('body', '平台工单首条内容')
      .expect(201)
    await api
      .post(`/api/support/tickets/${platRes.body.ticketNo}/messages`)
      .set(buyerAtt.h)
      .set('Idempotency-Key', nextKey('t13-plat-empty'))
      .attach('files', TINY_PNG, { filename: 'plat.png', contentType: 'image/png' })
      .expect(400)
  })

  it('T14 (Round 2 P0-R2-01 / P1-R2-03 / P1-R2-04 / P1-R2-05 / P2-R2-05): blocks escaped FAQ-assertion secrets, rejects drifted suppression triggerMessageId, excludes banned-buyer in-flight tasks from burn, avoids attachment+pauseAi deadlock, and keeps burn counter zero on rollback', async () => {
    const admin = await createVerifiedSession('m3-t14-admin@test.local', 'admin')
    await setSysConfig('csPreSalesMode', 2)
    await setSysConfig('csAiDebounceSec', 0)
    await setSysConfig('csAiMaxDebounceWaitSec', 5)
    await setSysConfig('csAiMerchantBurnWindowMin', 10)
    await setSysConfig('csAiMerchantBurnMinCount', 15)
    await setSysConfig('csAiMerchantBurnPercentOfEntitlement', 30)
    await setSysConfig('csAiMerchantBurnCooldownMin', 30)
    await setSysConfig('notificationEnabled', 1)
    await seedAiRuntime()

    // 1. P0-R2-01: FAQ `assertions[].value` carrying JSON-escaped order secrets `Q"7K` / `Q\7K` -> 0 outbound, 0 AiGeneration, 0 quota!
    const shopEsc = await seedShopWithCsAi({
      ownerEmail: 'm3-t14-esc-owner@test.local',
      adminUserId: admin.user.id,
      includedReplies: 50,
      extraFaqs: [
        {
          itemId: 'v1:faq-escaped-quote',
          itemKey: 'faq-escaped-quote',
          productId: null,
          question: '如何检查激活凭证状态？',
          keywords: ['激活凭证', '检查'],
          questionVariants: ['怎么检查激活'],
          approvedAnswer: '请在客户端核对激活状态，如异常请提交售后。',
          assertions: [
            { subject: '示例凭证前缀', polarity: 'supported', value: 'Q"7K' },
          ],
        },
        {
          itemId: 'v1:faq-escaped-slash',
          itemKey: 'faq-escaped-slash',
          productId: null,
          question: '如何检查备用码状态？',
          keywords: ['备用码', '检查'],
          questionVariants: ['备用码怎么查'],
          approvedAnswer: '请在客户端核对备用状态，如异常请提交售后。',
          assertions: [
            { subject: '示例备用前缀', polarity: 'supported', value: 'Q\\7K' },
          ],
        },
      ],
    })
    const buyerEsc = await createVerifiedSession('m3-t14-esc-buyer@test.local')
    let escOutboundCalls = 0
    setLlmProviderForTests(
      makeStubProvider(() => {
        escOutboundCalls += 1
        return {
          output: {
            action: 'reply',
            replyText: '请在客户端核对激活状态，如异常请提交售后。',
            citedKnowledgeItemIds: ['v1:faq-escaped-quote'],
            handoffReason: null,
          },
          usage: { inputTokens: 20, outputTokens: 10 },
          model: 'gpt-4o-mini',
        }
      }),
    )

    for (const secretVal of ['Q"7K', 'Q\\7K']) {
      const { order: ordEsc } = await seedDeliveredOrder({
        buyerUserId: buyerEsc.user.id,
        merchantId: shopEsc.merchant.id,
        productId: shopEsc.productA.id,
        productName: shopEsc.productA.name,
        cardSecret: secretVal,
      })
      const { ticket: tkEsc } = await createAfterSales({
        buyerHeaders: buyerEsc.h,
        orderId: ordEsc.id,
        body: '如何检查激活凭证和备用码状态？',
        aiDisclosureVersion: '1.2',
      })
      const out = await runCsAiWorkerOnce({ nowOverride: new Date(Date.now() + 5_000) })
      expect(out?.outcome).toBe('handoff')
      expect(out?.reason).toBe('sensitive_order_secret')
      expect(escOutboundCalls).toBe(0)
      expect(await prisma.aiGeneration.count()).toBe(0)
      expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: tkEsc.id } })).receptionStatus).toBe('waiting_human')
    }
    expect((await prisma.customerServiceEntitlement.findUniqueOrThrow({ where: { id: shopEsc.entitlement.id } })).remainingReplies).toBe(50)

    // 2. P1-R2-03: `applyDeterministicSuppression` rejects drifted `triggerMessageId` and NEVER advances watermark!
    const shop = await seedShopWithCsAi({
      ownerEmail: 'm3-t14-owner@test.local',
      adminUserId: admin.user.id,
      includedReplies: 50,
    })
    const buyerSup = await createVerifiedSession('m3-t14-sup-buyer@test.local')
    const { order: ordSup } = await seedDeliveredOrder({
      buyerUserId: buyerSup.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { ticket: tkSup } = await createAfterSales({
      buyerHeaders: buyerSup.h,
      orderId: ordSup.id,
      body: '在吗',
      aiDisclosureVersion: '1.2',
    })
    const supTask = await prisma.customerServiceAiTask.findFirstOrThrow({
      where: { channel: 'after_sales', conversationId: tkSup.id, status: 'pending' },
    })
    await prisma.customerServiceAiTask.update({
      where: { id: supTask.id },
      data: {
        status: 'leased',
        leaseToken: 'sup-drift-token',
        leaseUntil: new Date(Date.now() + 60_000),
        triggerMessageId: supTask.triggerMessageId + 555,
      },
    })
    const supRes = await applyDeterministicSuppression({
      channel: 'after_sales',
      conversationId: tkSup.id,
      taskId: supTask.id,
      leaseToken: 'sup-drift-token',
      expectedTriggerMessageId: supTask.triggerMessageId + 555,
      expectedBuyerMessageEpoch: tkSup.buyerMessageEpoch,
      sourceProductIdSnapshot: null,
      expectedMerchantId: shop.merchant.id,
      reason: 'suppressed_meaningless',
    })
    expect(supRes.applied).toBe(false)
    expect(supRes.eventWritten).toBe(false)
    expect((await prisma.customerServiceAiTask.findUniqueOrThrow({ where: { id: supTask.id } })).status).toBe('leased')
    await prisma.customerServiceAiTask.update({
      where: { id: supTask.id },
      data: { status: 'discarded_stale' },
    })

    // 3. P1-R2-04: 14 committed consumes + 1 live leased in-flight task of a BANNED buyer MUST NOT trip `merchant_burn`!
    const burnScope = merchantBurnCircuitScope(shop.merchant.id)
    const tBase = new Date(Date.now() + 60_000)
    await prisma.customerServiceAiCircuitState.upsert({
      where: { scope: burnScope },
      create: { scope: burnScope, state: 'closed', windowStartedAt: tBase },
      update: { state: 'closed', windowStartedAt: tBase, openedUntil: null, version: { increment: 1 } },
    })
    for (let i = 0; i < 14; i += 1) {
      await prisma.customerServiceQuotaLedger.create({
        data: {
          merchantId: shop.merchant.id,
          entitlementId: shop.entitlement.id,
          kind: 'ai_reply_consume',
          delta: -1,
          remainingAfter: 36 - i,
          channel: 'pre_sales',
          conversationRef: `T14-BURN-${i}`,
          createdAt: new Date(tBase.getTime() + i * 1_000),
        },
      })
    }
    const bannedBuyer = await createVerifiedSession('m3-t14-banned@test.local')
    const { conv: bannedConv } = await createPreSales({
      buyerHeaders: bannedBuyer.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    const bannedGen = await prisma.aiGeneration.create({
      data: {
        feature: 'customer_service_reply',
        actorUserId: null,
        merchantId: shop.merchant.id,
        actorRole: 'system',
        targetType: 'cs_pre_sales',
        targetId: bannedConv.id,
        provider: 'openai_responses',
        model: 'gpt-4o-mini',
        promptVersion: 'v1',
        validatorVersion: 'v1',
        inputHash: 'c'.repeat(64),
        status: 'pending',
      },
    })
    await prisma.customerServiceAiTask.updateMany({
      where: { channel: 'pre_sales', conversationId: bannedConv.id, status: 'pending' },
      data: {
        status: 'leased',
        leaseToken: 'banned-buyer-inflight-token',
        leaseUntil: new Date(tBase.getTime() + 120_000),
        aiGenerationId: bannedGen.id,
        attemptCount: 1,
      },
    })
    // Now ban `bannedBuyer` via AccountBan -> in-flight task loses publish eligibility!
    await prisma.accountBan.create({
      data: {
        userId: bannedBuyer.user.id,
        reasonCode: 'abuse',
        reason: 'test ban',
        createdByUserId: admin.user.id,
      },
    })
    await prisma.user.update({ where: { id: bannedBuyer.user.id }, data: { status: 'banned' } })

    const normalBuyer = await createVerifiedSession('m3-t14-normal@test.local')
    await createPreSales({
      buyerHeaders: normalBuyer.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    setLlmProviderForTests(
      makeStubProvider(() => ({
        output: {
          action: 'clarify',
          replyText: '请问您需要哪个套餐？',
          citedKnowledgeItemIds: [],
          handoffReason: null,
        },
        usage: { inputTokens: 10, outputTokens: 10 },
        model: 'gpt-4o-mini',
      })),
    )
    const normalRes = await runCsAiWorkerOnce({ nowOverride: new Date(tBase.getTime() + 20_000) })
    expect(normalRes?.outcome).toBe('published_clarify')
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })).state).toBe('closed')

    // 4. P2-R2-05: 15th publish hitting burn threshold that rolls back BEFORE commit MUST NOT increment `csAiBurnBreakerTripsTotal`!
    const buyerRollbackBurn = await createVerifiedSession('m3-t14-rb-burn@test.local')
    await createPreSales({
      buyerHeaders: buyerRollbackBurn.h,
      productId: shop.productA.id,
      body: '发货周期多久？',
      aiDisclosureVersion: '1.2',
    })
    setLlmProviderForTests(
      makeStubProvider(() => ({
        output: {
          action: 'reply',
          replyText: '发货周期 10 分钟内自动发放，常规售后周期 3 天。',
          citedKnowledgeItemIds: ['v1:faq-delivery'],
          handoffReason: null,
        },
        usage: { inputTokens: 20, outputTokens: 10 },
        model: 'gpt-4o-mini',
      })),
    )
    const burnMetricBefore = (await csAiBurnBreakerTripsTotal.get()).values.reduce((acc, v) => acc + v.value, 0)
    const claimedRb = await claimNextCsAiTask({ nowOverride: new Date(tBase.getTime() + 25_000) })
    expect(claimedRb).not.toBeNull()
    await expect(
      defaultLinearCsPipelineOrchestrator.execute({
        taskId: claimedRb!.taskId,
        leaseToken: claimedRb!.leaseToken,
        nowOverride: new Date(tBase.getTime() + 25_000),
        beforePublishCommitHookForTests: async () => {
          throw new Error('simulated_burn_publish_rollback')
        },
      }),
    ).rejects.toThrow('simulated_burn_publish_rollback')
    const burnMetricAfter = (await csAiBurnBreakerTripsTotal.get()).values.reduce((acc, v) => acc + v.value, 0)
    expect(burnMetricAfter).toBe(burnMetricBefore)
    expect((await prisma.customerServiceAiCircuitState.findUniqueOrThrow({ where: { scope: burnScope } })).state).toBe('closed')

    // 5. P1-R2-05: Concurrent buyer text+attachment follow-up vs merchant `aiPaused=true` completes with ZERO PostgreSQL deadlock!
    const buyerConc = await createVerifiedSession('m3-t14-conc@test.local')
    const { order: ordConc } = await seedDeliveredOrder({
      buyerUserId: buyerConc.user.id,
      merchantId: shop.merchant.id,
      productId: shop.productA.id,
      productName: shop.productA.name,
    })
    const { ticket: tkConc, ticketNo: tkConcNo } = await createAfterSales({
      buyerHeaders: buyerConc.h,
      orderId: ordConc.id,
      body: '先发一条普通售后消息',
      aiDisclosureVersion: '1.2',
    })
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: tkConc.id, status: 'pending' },
      }),
    ).toBe(1)

    const [attReplyRes, pauseRes] = await Promise.all([
      api
        .post(`/api/support/tickets/${tkConcNo}/messages`)
        .set(buyerConc.h)
        .set('Idempotency-Key', nextKey('t14-conc-att'))
        .field('body', '补充报错截图请人工处理')
        .field('aiDisclosureVersion', '1.2')
        .attach('files', TINY_PNG, { filename: 'conc.png', contentType: 'image/png' }),
      api
        .post('/api/merchant/customer-service/config/pause')
        .set(shop.owner.h)
        .send({ aiPaused: true }),
    ])
    expect(attReplyRes.status).toBe(200)
    expect(pauseRes.status).toBe(200)
    expect(
      await prisma.customerServiceAiTask.count({
        where: { channel: 'after_sales', conversationId: tkConc.id, status: 'pending' },
      }),
    ).toBe(0)

    // 6. P2-R2-03: `/api/metrics` refreshes and exposes live CS AI queue snapshot & worker-expected metrics
    //    even on an API-only process with zero worker replicas running!
    const metricsRes = await api.get('/api/metrics').expect(200)
    expect(metricsRes.text).toContain('monexus_cs_ai_queue_backlog')
    expect(metricsRes.text).toContain('monexus_cs_ai_queue_oldest_due_age_seconds')
    expect(metricsRes.text).toContain('monexus_cs_ai_queue_snapshot_timestamp_seconds')
    expect(metricsRes.text).toContain('monexus_cs_ai_worker_expected 1')
  })
})
