import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { __resetRedisForTests, __setRedisForTests, type RedisLike } from '../lib/redis.js'
import { api, createTestMerchant, createTestProduct } from './helpers.js'
import { deliverExternalResultInTx } from '../modules/fulfillment/apply.js'
import { processFulfillmentJob } from '../modules/fulfillment/jobProvider.js'
import { resolveOrder } from '../modules/admin/orderAdmin.js'
import { reviewOrderFulfillment } from '../modules/admin/fulfillmentReview.js'
import { createBan } from '../modules/accountGovernance/service.js'
import {
  computeEntitlementsFromGrants,
  computeMediaPolicyDigest,
  grantLegacyPassInTx,
  grantMediaEntitlementInTx,
} from '../modules/mediaEntitlements/ledger.js'
import { reconcileMediaPasses, runMediaLifecycleSweep } from '../modules/mediaEntitlements/lifecycleCron.js'
import { claimNextMediaOutboxForTest, runMediaEntitlementOutboxOnce } from '../modules/mediaEntitlements/outboxWorker.js'
import { setOrRenameEmbyUsername } from '../modules/mediaEntitlements/tgBindGift.js'
import { DAY_MS, GIB_BYTES, MEDIA_PASS_PROVIDER_ID, resolveMediaSku } from '../modules/mediaEntitlements/skuPolicy.js'
import { createOrder } from '../modules/orders/service.js'
import { prepareSignedJsonV2, signProtocolV2, verifyProtocolV2 } from '../lib/signedProtocolV2.js'
import { renderChatBindOtp } from '../lib/mailer/templates/kinds/chatBindOtp.js'
import { buildBotSignPayload } from '../modules/chatbot/service.js'
import { clearAccountQueryCachesForTests } from '../modules/xboardAccounts/bridgeQueries.js'
import { runMediaGiftEligibilityCheckOnce } from '../modules/mediaEntitlements/giftEligibilityWorker.js'
import { scheduleMediaGiftCheckIfTelegramBoundInTx } from '../lib/mediaGiftEligibilityHook.js'
import { createMediaPassProvider } from '../plugins/mediaPass/provider.js'

const TG_SECRET = 'tg-media-test-secret-0123456789abcdef0123456789abcdef'
const QQ_SECRET = 'qq-legacy-test-secret-0123456789abcdef0123456789abcdef'
const CORE_SECRET = 'media-core-test-secret-0123456789abcdef0123456789abcdef'

const BASE_QUOTA = 500n * GIB_BYTES

describe('mediaEntitlements SKU & ledger computation', () => {
  it('resolves supported pass and quota SKUs strictly', () => {
    expect(resolveMediaSku('media_pass_30d')).toMatchObject({ kind: 'pass_days', durationDays: 30, quotaBytes: 0n })
    expect(resolveMediaSku('media_pass_90d')).toMatchObject({ kind: 'pass_days', durationDays: 90, quotaBytes: 0n })
    expect(resolveMediaSku('media_pass_365d')).toMatchObject({ kind: 'pass_days', durationDays: 365, quotaBytes: 0n })
    expect(resolveMediaSku('media_quota_500g_30d')).toMatchObject({
      kind: 'quota',
      durationDays: 30,
      quotaBytes: 500n * GIB_BYTES,
    })
    expect(resolveMediaSku('unknown_sku')).toBeNull()
  })

  it('stacks early cross-SKU renewals and never inherits refunded order graceUntil (M5)', () => {
    const t0 = new Date('2027-01-01T00:00:00.000Z')
    const t1 = new Date('2027-01-10T00:00:00.000Z')

    const grants = [
      { kind: 'pass_days', status: 'active', durationDays: 30, quotaBytes: 0n, effectiveAt: t0, endsAt: null, grantSequence: 1 },
      { kind: 'pass_days', status: 'active', durationDays: 365, quotaBytes: 0n, effectiveAt: t1, endsAt: null, grantSequence: 2 },
    ]

    const full = computeEntitlementsFromGrants(grants, BASE_QUOTA, t1, 14, 72, null, 'inactive')
    expect(full.expiresAt?.toISOString()).toBe(new Date(t0.getTime() + 395 * DAY_MS).toISOString())
    expect(full.graceUntil?.toISOString()).toBe(new Date(t0.getTime() + 409 * DAY_MS).toISOString())

    const afterRefund = computeEntitlementsFromGrants(
      [grants[0], { ...grants[1], status: 'revoked' }],
      BASE_QUOTA,
      t1,
      14,
      72,
      null,
      'active',
    )
    expect(afterRefund.expiresAt?.toISOString()).toBe(new Date(t0.getTime() + 30 * DAY_MS).toISOString())
    expect(afterRefund.graceUntil?.toISOString()).toBe(new Date(t0.getTime() + 44 * DAY_MS).toISOString())
  })

  it('renews from now during grace period and tracks nextQuotaExpiryAt cleanly', () => {
    const t0 = new Date('2027-01-01T00:00:00.000Z')
    const t10 = new Date('2027-01-11T00:00:00.000Z')
    const t35 = new Date('2027-02-05T00:00:00.000Z')

    const grants = [
      { kind: 'pass_days', status: 'active', durationDays: 90, quotaBytes: 0n, effectiveAt: t0, endsAt: null, grantSequence: 1 },
      {
        kind: 'quota',
        status: 'active',
        durationDays: 30,
        quotaBytes: 500n * GIB_BYTES,
        effectiveAt: t0,
        endsAt: new Date(t0.getTime() + 30 * DAY_MS),
        grantSequence: 2,
      },
      {
        kind: 'quota',
        status: 'active',
        durationDays: 30,
        quotaBytes: 500n * GIB_BYTES,
        effectiveAt: t10,
        endsAt: new Date(t10.getTime() + 30 * DAY_MS),
        grantSequence: 3,
      },
    ]

    const bothActive = computeEntitlementsFromGrants(grants, BASE_QUOTA, t10, 14, 72, null, 'active')
    expect(bothActive.effectiveQuotaBytes).toBe(1500n * GIB_BYTES)
    expect(bothActive.nextQuotaExpiryAt?.toISOString()).toBe(new Date(t0.getTime() + 30 * DAY_MS).toISOString())

    const oneExpired = computeEntitlementsFromGrants(grants, BASE_QUOTA, t35, 14, 72, null, 'active')
    expect(oneExpired.effectiveQuotaBytes).toBe(1000n * GIB_BYTES)
    expect(oneExpired.nextQuotaExpiryAt?.toISOString()).toBe(new Date(t10.getTime() + 30 * DAY_MS).toISOString())
  })
})

describe('signedProtocolV2 media audiences & chatBindOtp platform copy', () => {
  it('enforces strict audience path isolation and platform-specific OTP copy', () => {
    const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    const ts = Date.now()
    const nonce = '00112233445566778899aabbccddeeff'

    const botReq = prepareSignedJsonV2(
      { audience: 'media_bot', path: '/api/bot/v2/media/entitlements', body: { platform: 'telegram', platformId: '6029904260' }, secret },
      ts,
      nonce,
    )
    expect(
      verifyProtocolV2(
        {
          audience: 'media_bot',
          method: 'POST',
          path: '/api/bot/v2/media/entitlements',
          timestampMs: ts,
          nonce,
          rawBody: Buffer.from(botReq.body, 'utf8'),
        },
        botReq.headers['x-monexus-signature'],
        secret,
        ts,
      ),
    ).toBe(true)

    expect(() =>
      signProtocolV2(
        {
          audience: 'media_bot',
          method: 'POST',
          path: '/api/bot/v2/xboard/profile',
          timestampMs: ts,
          nonce,
          rawBody: Buffer.from('{}'),
        },
        secret,
      ),
    ).toThrow()

    const tgMail = renderChatBindOtp({
      to: 'a@example.com',
      code: '654321',
      platform: 'telegram',
      botUsername: 'moyuan_media_bot',
    })
    expect(tgMail.subject).toContain('Telegram')
    expect(tgMail.text).toContain('@moyuan_media_bot')
    expect(tgMail.text).not.toContain('QQ')
  })
})

class InMemoryAtomicRedis implements RedisLike {
  values = new Set<string>()
  counters = new Map<string, number>()
  async get() { return null }
  async set(key: string) { if (this.values.has(key)) return null; this.values.add(key); return 'OK' }
  async del() { return 0 }
  async incr() { return 1 }
  async eval(_script: string, _numKeys: number, key: string, ttlMs?: string) {
    const next = (this.counters.get(key) ?? 0) + 1
    this.counters.set(key, next)
    return [next, Number(ttlMs ?? 60_000)]
  }
  async ping() { return 'PONG' }
}

async function createSessionToken(userId: number, role: string, mfaVerified = false, mfaVersion = 0): Promise<string> {
  const sid = randomUUID()
  await prisma.refreshToken.create({
    data: {
      tokenHash: createHmac('sha256', config.jwtSecret).update(sid).digest('hex'),
      userId,
      sessionId: sid,
      expiresAt: new Date(Date.now() + 7 * DAY_MS),
      absoluteExpiresAt: new Date(Date.now() + 7 * DAY_MS),
      sessionStartedAt: new Date(),
    },
  })
  return jwt.sign(
    { userId, role, sid, ...(role === 'admin' ? { mfaVerified, mfaVersion } : {}) },
    config.jwtSecret,
    { expiresIn: '1h' },
  )
}

async function startStubMediaCore(handler: (path: string, body: Record<string, unknown>) => { status: number; body: Record<string, unknown> } | Promise<{ status: number; body: Record<string, unknown> }>) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      void (async () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        calls.push({ path: req.url ?? '', body: parsed })
        const out = await handler(req.url ?? '', parsed)
        const raw = JSON.stringify(out.body)
        res.writeHead(out.status, { 'content-type': 'application/json' })
        res.end(raw)
      })()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

describe('PostgreSQL + Express media-pass & bot v2 integration (hardened R2)', () => {
  const origChatBot = config.chatBot
  const origTgMediaBot = config.tgMediaBot
  const origMediaPass = config.mediaPass
  const origFakaBridge = config.fakaBridge
  const origXboardAccounts = config.xboardAccounts
  const origAbuseHashKey = config.abuseHashKey

  beforeEach(() => {
    clearAccountQueryCachesForTests()
    __setRedisForTests(new InMemoryAtomicRedis())
    ;(config as unknown as Record<string, unknown>).abuseHashKey = Buffer.alloc(32, 9)
    ;(config as unknown as Record<string, unknown>).chatBot = {
      enabled: true,
      secret: QQ_SECRET,
      reminderEnabled: false,
    }
    ;(config as unknown as Record<string, unknown>).tgMediaBot = {
      enabled: true,
      secret: TG_SECRET,
      botUsername: 'moyuan_media_bot',
    }
    ;(config as unknown as Record<string, unknown>).mediaPass = {
      ...origMediaPass,
      enabled: true,
      coreUrl: 'http://127.0.0.1:19999',
      coreSecret: CORE_SECRET,
      allowHttp: true,
    }
  })

  afterEach(async () => {
    ;(config as unknown as Record<string, unknown>).chatBot = origChatBot
    ;(config as unknown as Record<string, unknown>).tgMediaBot = origTgMediaBot
    ;(config as unknown as Record<string, unknown>).mediaPass = origMediaPass
    ;(config as unknown as Record<string, unknown>).fakaBridge = origFakaBridge
    ;(config as unknown as Record<string, unknown>).xboardAccounts = origXboardAccounts
    ;(config as unknown as Record<string, unknown>).abuseHashKey = origAbuseHashKey
    clearAccountQueryCachesForTests()
    __resetRedisForTests()
  })

  it('blocks non-string platform & TG access on legacy /api/bot/* even when TG secret is unset (H1)', async () => {
    ;(config as unknown as Record<string, unknown>).tgMediaBot = {
      enabled: false,
      secret: undefined,
      botUsername: 'moyuan_media_bot',
    }
    const cases: Array<[unknown, number]> = [
      ['telegram', 403],
      [['telegram'], 400],
      [12345, 400],
    ]
    for (let i = 0; i < cases.length; i += 1) {
      const [badPlatform, expectedStatus] = cases[i]
      const ts = Date.now() + i * 100
      const body = { platform: badPlatform, platformId: '6029904260' }
      const sign = createHmac('sha256', QQ_SECRET)
        .update(buildBotSignPayload({ ...body, timestamp: ts, _path: '/profile' }), 'utf8')
        .digest('hex')
      const res = await api
        .post('/api/bot/profile')
        .set('X-Bot-Sign', sign)
        .set('X-Bot-Timestamp', String(ts))
        .send(body)
      expect(res.status).toBe(expectedStatus)
    }
  })

  it('handles concurrent cross-order delivery vs real resolveDispute refund & operator confirm_delivered (H2 + R2-H2 + M6)', async () => {
    const admin = await prisma.user.create({
      data: {
        email: `media-adm-h2-${Date.now()}@example.com`,
        password: 'hash',
        status: 'active',
        role: 'admin',
        emailVerified: new Date(),
      },
    })
    await prisma.adminAuthorization.create({ data: { userId: admin.id, tier: 'super', version: 1 } })

    const user = await prisma.user.create({
      data: {
        email: `media-ord-${Date.now()}@example.com`,
        password: 'hash',
        status: 'active',
        role: 'user',
        emailVerified: new Date(),
        pointAccount: { create: { balance: 1000, frozenBalance: 450, generalBalance: 1000, checkinBalance: 0 } },
      },
    })
    const { merchant } = await createTestMerchant(`media-merch-${Date.now()}@example.com`, 'merchant123', {
      status: 'active',
      name: 'Media Shop',
    })
    const product = await createTestProduct('Media Pass', 150, 10, ['slot-1', 'slot-2'], merchant.id)
    const offer = await prisma.offer.create({
      data: {
        productId: product.id,
        name: '30d Pass',
        price: 150,
        validityDays: 30,
        externalIntegration: MEDIA_PASS_PROVIDER_ID,
        externalSku: 'media_pass_30d',
      },
    })

    const mkOrder = async (status: 'pending' | 'processing' = 'processing', jobStatus: 'pending' | 'needs_reconcile' = 'pending', withRef = true) => {
      const order = await prisma.order.create({
        data: {
          userId: user.id,
          merchantId: merchant.id,
          productId: product.id,
          offerId: offer.id,
          price: 150,
          holdingPoints: 150,
          generalPointsUsed: 150,
          checkinPointsUsed: 0,
          status,
          deliveryModeSnapshot: 'external_auto',
          externalFulfillmentProvider: MEDIA_PASS_PROVIDER_ID,
          productNameSnapshot: 'Media Pass',
          offerNameSnapshot: '30d Pass',
        },
      })
      const job = await prisma.fulfillmentJob.create({
        data: {
          orderId: order.id,
          providerId: MEDIA_PASS_PROVIDER_ID,
          operationKey: `MN-media_pass-${order.id}`,
          skuSnapshot: 'media_pass_30d',
          inputSnapshot: { monexusUserId: user.id, sku: 'media_pass_30d' },
          ...(withRef ? { evidence: { reference: `mc:monexus-prod:${user.id}:MN-media_pass-${order.id}` } } : {}),
          status: jobStatus,
          attempts: jobStatus === 'needs_reconcile' ? 3 : 1,
        },
      })
      return { order, job }
    }

    const { order: orderA } = await mkOrder()
    const { order: orderB } = await mkOrder()
    const { order: orderC } = await mkOrder('processing', 'needs_reconcile', false)

    // Deliver order A, then move it to `disputed` so real admin `resolveDispute(..., { result: 'refund' })` executes!
    await prisma.$transaction(tx =>
      deliverExternalResultInTx(tx, {
        orderId: orderA.id,
        action: { start: 'media.start', deliver: 'media.deliver' },
        startNote: 'start',
        publicNote: 'done',
        deliveryContent: 'delivered A',
        captureReason: 'capture A',
      }),
    )
    await prisma.order.update({ where: { id: orderA.id }, data: { status: 'disputed' } })

    // Real concurrent cross-order delivery (Order B) vs REAL admin dispute refund + wallet refund (Order A)!
    await Promise.all([
      prisma.$transaction(tx =>
        deliverExternalResultInTx(tx, {
          orderId: orderB.id,
          action: { start: 'media.start', deliver: 'media.deliver' },
          startNote: 'start',
          publicNote: 'done',
          deliveryContent: 'delivered B',
          captureReason: 'capture B',
        }),
      ),
      resolveOrder(admin.id, orderA.id, { result: 'refund', note: 'concurrent real dispute refund test' }),
    ])

    const finalPass = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: user.id } })
    expect(finalPass.lifecycleState).toBe('active')
    expect(finalPass.policyVersion).toBe(3)
    const refundedA = await prisma.order.findUniqueOrThrow({ where: { id: orderA.id } })
    expect(refundedA.status).toBe('refunded')

    // R2-H2: Operator `confirm_delivered` on a `needs_reconcile` media_pass order with no prior remote reference
    // writes audited operator evidence and completes delivery cleanly!
    const manualRes = await reviewOrderFulfillment(
      admin.id,
      orderC.id,
      {
        action: 'confirm_delivered',
        evidence: '已人工登录 media-core 与 Emby 核对用户 mn_user 已完成初始化与权限隔离',
        deliveryContent: '✅ 已核对开通媒体通行证（人工补录）',
      },
      `op-confirm-${orderC.id}`,
    )
    expect(manualRes.outcome).toBe('delivered')
    const passAfterC = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: user.id } })
    expect(passAfterC.policyVersion).toBe(4)

    // M6: Reusing operationKey for another user MUST reject with 409 conflict
    const otherUser = await prisma.user.create({
      data: { email: `media-other-${Date.now()}@example.com`, password: 'hash', status: 'active', role: 'user' },
    })
    await expect(
      prisma.$transaction(tx =>
        grantMediaEntitlementInTx(tx, {
          userId: otherUser.id,
          orderId: orderB.id,
          operationKey: `MN-media_pass-${orderB.id}`,
          sku: 'media_pass_30d',
        }),
      ),
    ).rejects.toMatchObject({ status: 409 })
  })

  it('serializes first-time provisioning with concurrent account ban so banned user never stays allowed=true (H3)', async () => {
    const admin = await prisma.user.create({
      data: {
        email: `media-adm-h3-${Date.now()}@example.com`,
        password: 'hash',
        status: 'active',
        role: 'admin',
        emailVerified: new Date(),
      },
    })
    await prisma.adminAuthorization.create({ data: { userId: admin.id, tier: 'super', version: 1 } })
    const victim = await prisma.user.create({
      data: {
        email: `media-vic-h3-${Date.now()}@example.com`,
        password: 'hash',
        status: 'active',
        role: 'user',
        emailVerified: new Date(),
      },
    })

    await Promise.all([
      prisma.$transaction(tx =>
        grantLegacyPassInTx(tx, { userId: victim.id, durationDays: 30, operationKey: `h3-${victim.id}` }),
      ),
      createBan(admin.id, victim.id, `ban-${victim.id}`, {
        reasonCode: 'abuse',
        reason: 'test concurrent ban',
        expiresAt: null,
      }),
    ])

    const latestOutbox = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
      where: { pass: { userId: victim.id }, eventType: 'policy_sync' },
      orderBy: [{ policyVersion: 'desc' }, { id: 'desc' }],
    })
    const payload = latestOutbox.payload as Record<string, unknown>
    expect(payload.accountBanned).toBe(true)
    expect(payload.allowed).toBe(false)
  })

  it('enforces admin RBAC, MFA, migration guards, same-version digest conflict, and atomic bindingId unbind (H8 + M3 + R2-H5 + M6 + M9)', async () => {
    let remoteDigestMode: 'conflict_same_ver' | 'normal' = 'conflict_same_ver'
    const stub = await startStubMediaCore((path, body) => {
      if (path === '/internal/migration/import') {
        return { status: 200, body: { ok: true, embyUsername: body.embyUsername, pikpakRootPath: body.pikpakRootPath } }
      }
      if (path === '/internal/password/set') {
        return { status: 200, body: { ok: true, embyUsername: 'mn_test', sessionsRevoked: true } }
      }
      if (path === '/internal/principal/status') {
        return { status: 200, body: { provisioned: true, appliedPolicyVersion: 1, desiredPolicyVersion: 1 } }
      }
      if (path === '/internal/policy/apply') {
        const ver = Number(body.policyVersion ?? 0)
        if (remoteDigestMode === 'conflict_same_ver' && ver === 1) {
          return {
            status: 409,
            body: {
              ok: false,
              code: 'POLICY_DIGEST_CONFLICT',
              appliedPolicyVersion: 1,
              desiredPolicyVersion: 1,
              appliedPolicyDigest: 'deadbeef'.repeat(8),
            },
          }
        }
        return {
          status: 200,
          body: {
            ok: true,
            skipped: false,
            appliedPolicyVersion: ver,
            desiredPolicyVersion: ver,
            appliedPolicyDigest: body.policyDigest,
          },
        }
      }
      return { status: 200, body: { ok: true } }
    })

    try {
      ;(config as unknown as Record<string, unknown>).mediaPass = {
        ...config.mediaPass,
        enabled: true,
        coreUrl: stub.url,
        coreSecret: CORE_SECRET,
        allowHttp: true,
      }

      const pwHash = await bcrypt.hash('MoNexusLogin!123', 4)
      const admin = await prisma.user.create({
        data: {
          email: `media-adm-h8-${Date.now()}@example.com`,
          password: pwHash,
          status: 'active',
          role: 'admin',
          mfaEnabled: true,
          mfaVersion: 1,
          emailVerified: new Date(),
        },
      })
      await prisma.adminAuthorization.create({ data: { userId: admin.id, tier: 'operator', version: 1 } })
      await prisma.adminPermissionGrant.createMany({
        data: [
          { userId: admin.id, permissionCode: 'settings.manage', grantedBy: admin.id, reason: 'test' },
          { userId: admin.id, permissionCode: 'orders.resolve', grantedBy: admin.id, reason: 'test' },
        ],
      })
      const adminTgId = '9000012345'
      const binding = await prisma.chatBinding.create({
        data: { platform: 'telegram', platformId: adminTgId, userId: admin.id },
      })

      const target = await prisma.user.create({
        data: {
          email: `media-tgt-h8-${Date.now()}@example.com`,
          password: pwHash,
          status: 'active',
          role: 'user',
          emailVerified: new Date(),
        },
      })

      const adminTokenWithMfa = await createSessionToken(admin.id, 'admin', true, 1)
      const adminTokenNoMfa = await createSessionToken(admin.id, 'admin', false, 1)

      // M6: Partial migration args (legacyFolder without embyUserId) -> 400 without calling media-core!
      const partialRes = await api
        .post('/api/media/admin/legacy-grant')
        .set('Authorization', `Bearer ${adminTokenWithMfa}`)
        .send({ userId: target.id, durationDays: 30, operationKey: `partial-${target.id}`, legacyFolder: 'Users/qiuqiuren' })
      expect(partialRes.status).toBe(400)
      expect(stub.calls.length).toBe(0)

      // Full migration succeeds; duplicate key replay does NOT call remote media-core a second time!
      const okLegacy = await api
        .post('/api/media/admin/legacy-grant')
        .set('Authorization', `Bearer ${adminTokenWithMfa}`)
        .send({
          userId: target.id,
          durationDays: 30,
          operationKey: `leg-${target.id}`,
          legacyFolder: 'Users/qiuqiuren',
          embyUserId: 'emby-qiu',
          embyUsername: 'qiuqiuren',
        })
      expect(okLegacy.status).toBe(200)
      const callsAfterFirst = stub.calls.length
      expect(callsAfterFirst).toBe(1)

      const replayLegacy = await api
        .post('/api/media/admin/legacy-grant')
        .set('Authorization', `Bearer ${adminTokenWithMfa}`)
        .send({
          userId: target.id,
          durationDays: 30,
          operationKey: `leg-${target.id}`,
          legacyFolder: 'Users/qiuqiuren',
          embyUserId: 'emby-qiu',
          embyUsername: 'qiuqiuren',
        })
      expect(replayLegacy.status).toBe(200)
      expect(stub.calls.length).toBe(callsAfterFirst)

      // R2-H5: Same policyVersion (1) with divergent digest -> Outbox marks failed (`POLICY_DIGEST_MISMATCH_REMOTE`)!
      await runMediaEntitlementOutboxOnce()
      const failedRow = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
        where: { pass: { userId: target.id }, eventType: 'policy_sync' },
      })
      expect(failedRow.status).toBe('failed')
      expect(failedRow.lastError).toBe('POLICY_DIGEST_MISMATCH_REMOTE')

      // Reconcile bumps version to 2 and delivers cleanly!
      remoteDigestMode = 'normal'
      const recRes = await api
        .post('/api/media/admin/reconcile')
        .set('Authorization', `Bearer ${adminTokenWithMfa}`)
        .send({ userId: target.id, redriveFailedOutbox: false, syncRemoteVersions: true })
      expect(recRes.status).toBe(200)
      await runMediaEntitlementOutboxOnce()
      const deliveredRow = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
        where: { pass: { userId: target.id }, policyVersion: 2 },
      })
      expect(deliveredRow.status).toBe('delivered')
      const deliveredPayload = deliveredRow.payload as Record<string, unknown>
      expect(deliveredPayload.policyDigest).toBe(
        computeMediaPolicyDigest({
          serviceNamespace: String(deliveredPayload.serviceNamespace),
          userId: Number(deliveredPayload.userId),
          allowed: Boolean(deliveredPayload.allowed),
          accountBanned: Boolean(deliveredPayload.accountBanned),
          lifecycleState: String(deliveredPayload.lifecycleState),
          expiresAt: (deliveredPayload.expiresAt as string | null) ?? null,
          graceUntil: (deliveredPayload.graceUntil as string | null) ?? null,
          baseQuotaBytes: String(deliveredPayload.baseQuotaBytes),
          effectiveQuotaBytes: String(deliveredPayload.effectiveQuotaBytes),
          purgeGeneration: Number(deliveredPayload.purgeGeneration),
        }),
      )

      // M3: Admin password change requires MFA
      await prisma.$transaction(tx =>
        grantLegacyPassInTx(tx, { userId: admin.id, durationDays: 30, operationKey: `adm-pass-${admin.id}` }),
      )
      await api
        .post('/api/media/password')
        .set('Authorization', `Bearer ${adminTokenNoMfa}`)
        .send({ currentPassword: 'MoNexusLogin!123', newPassword: 'EmbyNewPass!456' })
        .expect(403)
      const pwOk = await api
        .post('/api/media/password')
        .set('Authorization', `Bearer ${adminTokenWithMfa}`)
        .send({ currentPassword: 'MoNexusLogin!123', newPassword: 'EmbyNewPass!456' })
        .expect(200)
      expect(pwOk.body.sessionsRevoked).toBe(true)

      // M9 / R3-M5: Unbind REQUIRES both valid expectedBindingId and expectedUserId (legacy missing bindingId -> 400; stale -> 409)
      const legacyUnbind = prepareSignedJsonV2({
        audience: 'media_bot',
        path: '/api/bot/v2/media/unbind',
        body: { platform: 'telegram', platformId: adminTgId, expectedUserId: admin.id },
        secret: TG_SECRET,
      })
      await api.post('/api/bot/v2/media/unbind').set(legacyUnbind.headers).send(legacyUnbind.body).expect(400)

      const staleUnbind = prepareSignedJsonV2({
        audience: 'media_bot',
        path: '/api/bot/v2/media/unbind',
        body: { platform: 'telegram', platformId: adminTgId, expectedBindingId: binding.id + 999, expectedUserId: admin.id },
        secret: TG_SECRET,
      })
      await api.post('/api/bot/v2/media/unbind').set(staleUnbind.headers).send(staleUnbind.body).expect(409)

      const goodUnbind = prepareSignedJsonV2({
        audience: 'media_bot',
        path: '/api/bot/v2/media/unbind',
        body: { platform: 'telegram', platformId: adminTgId, expectedBindingId: binding.id, expectedUserId: admin.id },
        secret: TG_SECRET,
      })
      const ubRes = await api.post('/api/bot/v2/media/unbind').set(goodUnbind.headers).send(goodUnbind.body).expect(200)
      expect(ubRes.body.unbound).toBe(true)

      // R3-M1: Concurrent legacy-grant with same operationKey and different target -> ONLY one hits media-core, second gets 409!
      const admin2 = await prisma.user.create({
        data: {
          email: `media-adm2-${Date.now()}@example.com`,
          password: pwHash,
          status: 'active',
          role: 'admin',
          mfaEnabled: true,
          mfaVersion: 1,
          emailVerified: new Date(),
        },
      })
      await prisma.adminAuthorization.create({ data: { userId: admin2.id, tier: 'super', version: 1 } })
      const admin2Token = await createSessionToken(admin2.id, 'admin', true, 1)
      const target2 = await prisma.user.create({
        data: { email: `media-tgt2-${Date.now()}@example.com`, password: pwHash, status: 'active', role: 'user' },
      })
      const callsBeforeRace = stub.calls.filter(c => c.path === '/internal/migration/import').length
      const raceKey = `race-leg-${Date.now()}`
      const [r1, r2] = await Promise.all([
        api
          .post('/api/media/admin/legacy-grant')
          .set('Authorization', `Bearer ${adminTokenWithMfa}`)
          .send({
            userId: target2.id,
            durationDays: 30,
            operationKey: raceKey,
            legacyFolder: 'Users/moyuan',
            embyUserId: 'emby-u-moyuan',
            embyUsername: 'u_moyuan',
          }),
        api
          .post('/api/media/admin/legacy-grant')
          .set('Authorization', `Bearer ${admin2Token}`)
          .send({
            userId: target.id,
            durationDays: 30,
            operationKey: raceKey,
            legacyFolder: 'Users/moyuan',
            embyUserId: 'emby-u-moyuan',
            embyUsername: 'u_moyuan',
          }),
      ])
      expect([r1.status, r2.status].sort()).toEqual([200, 409])
      expect(stub.calls.filter(c => c.path === '/internal/migration/import').length).toBe(callsBeforeRace + 1)

      // R4-M1: Legacy migration with import fields MUST return 503 (no grant & no receipt) when mediaPass.enabled is false!
      ;(config as unknown as Record<string, unknown>).mediaPass = {
        ...config.mediaPass,
        enabled: false,
      }
      const disabledTarget = await prisma.user.create({
        data: { email: `media-dis-${Date.now()}@example.com`, password: pwHash, status: 'active', role: 'user' },
      })
      const disKey = `dis-leg-${Date.now()}`
      const disRes = await api
        .post('/api/media/admin/legacy-grant')
        .set('Authorization', `Bearer ${adminTokenWithMfa}`)
        .send({
          userId: disabledTarget.id,
          durationDays: 30,
          operationKey: disKey,
          legacyFolder: 'Users/qiuqiuren',
          embyUserId: 'emby-qiu-dis',
          embyUsername: 'qiuqiuren',
        })
      expect(disRes.status).toBe(503)
      expect(await prisma.mediaEntitlementGrant.findUnique({ where: { operationKey: disKey } })).toBeNull()
      expect(await prisma.adminCommandReceipt.findUnique({ where: { id: `media:legacy_grant:${disKey}` } })).toBeNull()
      ;(config as unknown as Record<string, unknown>).mediaPass = {
        ...config.mediaPass,
        enabled: true,
      }
    } finally {
      await stub.close()
    }
  })

  it('durably retries /internal/fulfillment/cancel via MediaEntitlementOutbox after operator confirm_cancelled (R4-H3)', async () => {
    let cancelAttempts = 0
    const stub = await startStubMediaCore(path => {
      if (path === '/internal/fulfillment/cancel') {
        cancelAttempts += 1
        if (cancelAttempts === 1) {
          return { status: 503, body: { code: 'TEMPORARY_UNAVAILABLE' } }
        }
        return { status: 200, body: { kind: 'processing', retryAfterMs: 5000 } }
      }
      return { status: 200, body: { ok: true } }
    })

    try {
      ;(config as unknown as Record<string, unknown>).mediaPass = {
        ...config.mediaPass,
        enabled: true,
        coreUrl: stub.url,
        coreSecret: CORE_SECRET,
        allowHttp: true,
      }

      const { merchant } = await createTestMerchant(`r4h3-merch-${Date.now()}@example.com`, 'merchant123', {
        status: 'active',
        name: 'Media Shop R4H3',
      })
      const product = await createTestProduct('Media Pass R4H3', 200, 10, ['slot-r4h3'], merchant.id)
      const offer = await prisma.offer.create({
        data: {
          productId: product.id,
          name: '30天通行证',
          price: 200,
          validityDays: 30,
          externalIntegration: MEDIA_PASS_PROVIDER_ID,
          externalSku: 'media_pass_30d',
        },
      })
      const buyer = await prisma.user.create({
        data: {
          email: `r4h3-buyer-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          role: 'user',
          emailVerified: new Date(),
          pointAccount: { create: { balance: 0, frozenBalance: 200, generalBalance: 0, checkinBalance: 0 } },
        },
      })
      const admin = await prisma.user.create({
        data: {
          email: `r4h3-admin-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          role: 'admin',
          emailVerified: new Date(),
        },
      })
      await prisma.adminAuthorization.create({ data: { userId: admin.id, tier: 'super', version: 1 } })

      const order = await prisma.order.create({
        data: {
          userId: buyer.id,
          merchantId: merchant.id,
          productId: product.id,
          offerId: offer.id,
          price: 200,
          holdingPoints: 200,
          generalPointsUsed: 200,
          checkinPointsUsed: 0,
          status: 'processing',
          deliveryModeSnapshot: 'external_auto',
          externalFulfillmentProvider: MEDIA_PASS_PROVIDER_ID,
          cancelRequestedAt: new Date(Date.now() - 60_000),
          productNameSnapshot: 'Media Pass 30D',
          offerNameSnapshot: '30天',
        },
      })
      const opKey = `MN-${MEDIA_PASS_PROVIDER_ID}-${order.id}`
      await prisma.fulfillmentJob.create({
        data: {
          orderId: order.id,
          providerId: MEDIA_PASS_PROVIDER_ID,
          operationKey: opKey,
          skuSnapshot: 'media_pass_30d',
          inputSnapshot: { monexusUserId: buyer.id, sku: 'media_pass_30d', serviceNamespace: config.mediaPass.namespace },
          status: 'needs_reconcile',
          attempts: 1,
          cancelRequested: true,
        },
      })

      const rev = await reviewOrderFulfillment(admin.id, order.id, {
        action: 'confirm_cancelled',
        evidence: 'Verified remote media-core op has no enabled Emby principal and timed out before creation.',
      })
      expect(rev.outcome).toBe('refunded')

      const outbox = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({
        where: { eventId: `fulfillment_cancel:${opKey}` },
      })
      expect(outbox.eventType).toBe('fulfillment_cancel')
      expect(outbox.status).toBe('pending')

      // 1st outbox delivery hits 503 -> MUST stay pending for retry!
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const afterFail = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: outbox.id } })
      expect(afterFail.status).toBe('pending')
      expect(afterFail.attempts).toBe(1)

      // Make immediately eligible and retry after media-core recovers -> delivered!
      await prisma.mediaEntitlementOutbox.update({
        where: { id: outbox.id },
        data: { nextAttemptAt: new Date(Date.now() - 1_000) },
      })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const afterOk = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: outbox.id } })
      expect(afterOk.status).toBe('delivered')
      expect(cancelAttempts).toBe(2)
      const cancelCall = stub.calls.find(c => c.path === '/internal/fulfillment/cancel')
      expect(cancelCall?.body.operationKey).toBe(opKey)
    } finally {
      await stub.close()
    }
  })

  it('sweeps 65 reminders + 65 quota packs without starvation, ignores banned users in SQL, and catches direct pending_purge (M4 + M-purge)', async () => {
    const t0 = new Date('2027-01-01T00:00:00.000Z')
    // Insert 55 banned users (> single batch size 50!) with earlier expiry to prove SQL pushdown prevents starvation!
    for (let b = 0; b < 55; b += 1) {
      const bu = await prisma.user.create({
        data: { email: `banned-rem-${b}-${Date.now()}@example.com`, password: 'hash', status: 'banned', role: 'user' },
      })
      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: String(6100000 + b), userId: bu.id } })
      await prisma.$transaction(tx =>
        grantLegacyPassInTx(tx, { userId: bu.id, durationDays: 59, operationKey: `ban-base-${bu.id}` }, t0),
      )
    }

    const count = 65
    for (let i = 0; i < count; i += 1) {
      const u = await prisma.user.create({
        data: {
          email: `starve-${i}-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          role: 'user',
          emailVerified: new Date(),
        },
      })
      await prisma.chatBinding.create({
        data: { platform: 'telegram', platformId: String(7000000 + i), userId: u.id },
      })
      const { pass } = await prisma.$transaction(tx =>
        grantLegacyPassInTx(tx, { userId: u.id, durationDays: 60, operationKey: `starve-base-${u.id}` }, t0),
      )
      await prisma.$transaction(async tx => {
        await tx.mediaEntitlementGrant.create({
          data: {
            passId: pass.id,
            orderId: null,
            operationKey: `starve-qdirect-${u.id}`,
            kind: 'quota',
            skuSnapshot: 'media_quota_500g_30d',
            durationDays: 30,
            quotaBytes: 500n * GIB_BYTES,
            effectiveAt: t0,
            startsAt: t0,
            endsAt: new Date(t0.getTime() + 30 * DAY_MS),
            grantSequence: 2,
            status: 'active',
            source: 'admin_grant',
          },
        })
        await tx.mediaPass.update({
          where: { id: pass.id },
          data: {
            effectiveQuotaBytes: 1000n * GIB_BYTES,
            nextQuotaExpiryAt: new Date(t0.getTime() + 30 * DAY_MS),
            lastGrantSequence: 2,
          },
        })
      })
    }

    // Also create a pass that jumped straight to `pending_purge` after a long outage (without ever emitting purge_pending)!
    const outageUser = await prisma.user.create({
      data: { email: `outage-purge-${Date.now()}@example.com`, password: 'hash', status: 'active', role: 'user' },
    })
    const { pass: outagePass } = await prisma.$transaction(tx =>
      grantLegacyPassInTx(tx, { userId: outageUser.id, durationDays: 10, operationKey: `outage-${outageUser.id}` }, t0),
    )
    await prisma.mediaPass.update({
      where: { id: outagePass.id },
      data: { lifecycleState: 'pending_purge' },
    })

    // At t0 + 31d: all 65 quota packs downgrade AND outagePass emits its missed `purge_pending` card!
    const qSweep = await runMediaLifecycleSweep(new Date(t0.getTime() + 31 * DAY_MS))
    expect(qSweep.quotaDowngraded).toBe(count)
    expect(qSweep.pendingPurge).toBe(1)
    // Repeating does NOT duplicate `purge_pending`!
    const qSweep2 = await runMediaLifecycleSweep(new Date(t0.getTime() + 31 * DAY_MS))
    expect(qSweep2.pendingPurge).toBe(0)

    // At t0 + 58d: all 65 active users receive reminders in ONE sweep (10 banned users skipped in SQL)!
    const rSweep = await runMediaLifecycleSweep(new Date(t0.getTime() + 58 * DAY_MS))
    expect(rSweep.reminders).toBe(count)
    const rSweep2 = await runMediaLifecycleSweep(new Date(t0.getTime() + 58 * DAY_MS))
    expect(rSweep2.reminders).toBe(0)
  })

  it('supports V2 event-driven gift eligibility (cooldown bypass + generation fence), Scheme A custom/auto username, live rename, strict readiness, needs_manual, and anti-abuse guards', async () => {
    const fakaSecret = 'faka-v2-test-secret-0123456789abcdef0123456789abcdef'
    const instanceId = randomUUID()
    const xboardStatusByUser = new Map<string, 'active' | 'expired' | 'no_plan' | 'blocked'>()
    let failXboard = false
    let onXboardSubscriptionQuery: ((xboardUserId: string) => Promise<void> | void) | null = null

    const stubFaka: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c as Buffer))
      req.on('end', () => {
        void (async () => {
          if (failXboard) {
            res.writeHead(503, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ success: false, protocol_version: 2, request_id: null, error_code: 'BRIDGE_UNAVAILABLE' }))
            return
          }
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>
          const nowIso = new Date().toISOString()
          if (req.url === '/plugin/faka-bridge/v2/capabilities') {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              success: true,
              protocol_version: 2,
              request_id: parsed.request_id,
              queried_at: nowIso,
              plugin_version: '1.0.0',
              build_id: 'a'.repeat(64),
              core_adapter: 'xboard-eloquent-read-v1',
              capabilities: {
                resolve_by_order: true,
                subscription_by_user_id: true,
                reset_idempotency: false,
                reset_status: false,
                cancel_tombstone: false,
                paid_reset_by_user_id: false,
              },
            }))
            return
          }
          if (req.url === '/plugin/faka-bridge/v2/user-subscription') {
            if (onXboardSubscriptionQuery) {
              await onXboardSubscriptionQuery(parsed.user_id)
            }
            const st = xboardStatusByUser.get(parsed.user_id) ?? 'no_plan'
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              success: true,
              protocol_version: 2,
              request_id: parsed.request_id,
              queried_at: nowIso,
              account: { user_id: parsed.user_id, email: `xb-${parsed.user_id}@example.com` },
              subscription: {
                status: st,
                plan_id: st === 'no_plan' ? null : '3',
                plan_name: st === 'no_plan' ? null : '战斗老母鸡套餐',
                total_bytes: '1000',
                upload_bytes: '100',
                download_bytes: '200',
                used_bytes: '300',
                remaining_bytes: '700',
                expires_at: null,
                next_reset_at: null,
                reset_count: '0',
              },
            }))
            return
          }
          res.writeHead(404)
          res.end()
        })()
      })
    })
    await new Promise<void>(resolve => stubFaka.listen(0, '127.0.0.1', resolve))
    const fakaPort = (stubFaka.address() as AddressInfo).port
    const fakaOrigin = `http://127.0.0.1:${fakaPort}`

    let firstExecTransient = true
    let autoCheckRejectsRemaining = 0
    let autoExecTakenOnce = false
    let customExecTakenOnce = false
    let renameFailTaken = false
    let renameAmbiguousDropOnce = false
    let incompleteReadinessOnce = false
    let manualErrorUserId = -1
    let onFulfillmentExecHook: ((uid: number) => Promise<void> | void) | null = null
    let onPolicyApplyHook: ((uid: number, ver: number) => Promise<void> | void) | null = null
    const takenEmbyNames = new Set<string>(['existing_emby'])
    const liveEmbyNamesByUid = new Map<number, string>()
    const seenOpKeys = new Map<string, string>()

    const stubCore = await startStubMediaCore(async (path, body) => {
      if (path === '/internal/username/check') {
        const uname = String(body.username ?? '').trim().toLowerCase()
        if (autoCheckRejectsRemaining > 0 && uname.startsWith('mv_')) {
          autoCheckRejectsRemaining -= 1
          return { status: 200, body: { available: false, reason: 'taken_emby' } }
        }
        if (takenEmbyNames.has(uname)) {
          return { status: 200, body: { available: false, reason: 'taken_emby' } }
        }
        return { status: 200, body: { available: true } }
      }
      if (path === '/internal/principal/status') {
        const uid = Number(body.userId ?? 0)
        const live = liveEmbyNamesByUid.get(uid)
        return {
          status: 200,
          body: live
            ? { provisioned: true, liveSynced: true, embyUsername: live, appliedPolicyVersion: 2, desiredPolicyVersion: 2 }
            : { provisioned: false },
        }
      }
      if (path === '/internal/principal/rename') {
        const uid = Number(body.userId ?? 0)
        if (renameFailTaken) {
          return { status: 409, body: { ok: false, code: 'USERNAME_TAKEN' } }
        }
        const nextName = String(body.newUsername ?? '')
        takenEmbyNames.add(nextName.toLowerCase())
        liveEmbyNamesByUid.set(uid, nextName)
        if (renameAmbiguousDropOnce) {
          renameAmbiguousDropOnce = false
          // Emby already committed `nextName`, then HTTP gateway drops response with 502!
          return { status: 502, body: { code: 'BAD_GATEWAY' } }
        }
        return { status: 200, body: { ok: true, embyUsername: nextName } }
      }
      if (path === '/internal/password/reset') {
        const uid = Number(body.userId ?? 0)
        return {
          status: 200,
          body: {
            ok: true,
            embyUsername: liveEmbyNamesByUid.get(uid) ?? `mn_${uid}`,
            password: 'Ab3k9xP2mQ7n',
            sessionsRevoked: true,
          },
        }
      }
      if (path === '/internal/fulfillment/recover') {
        return { status: 200, body: { ok: true, recovered: true } }
      }
      if (path === '/internal/fulfillment/execute') {
        const uid = Number((body.subject as { userId: number }).userId)
        const opKey = String(body.operationKey ?? '')
        const desired = typeof body.desiredEmbyUsername === 'string' && body.desiredEmbyUsername
          ? body.desiredEmbyUsername
          : `mn_${uid}`
        // Enforce media-core's real digest-conflict invariant: same opKey + different username -> 409!
        const prevDesired = seenOpKeys.get(opKey)
        if (prevDesired !== undefined && prevDesired !== desired) {
          return { status: 409, body: { code: 'OPERATION_CONFLICT' } }
        }
        seenOpKeys.set(opKey, desired)

        if (uid === manualErrorUserId) {
          return {
            status: 200,
            body: {
              kind: 'processing',
              state: 'needs_manual',
              stage: 'pikpak_marker',
              code: 'OWNER_MARKER_CONFLICT',
              retryable: false,
              retryAfterMs: 30000,
            },
          }
        }
        if (customExecTakenOnce || autoExecTakenOnce) {
          customExecTakenOnce = false
          autoExecTakenOnce = false
          return {
            status: 200,
            body: {
              kind: 'failed_without_effect',
              code: 'USERNAME_TAKEN',
            },
          }
        }
        if (firstExecTransient) {
          firstExecTransient = false
          return { status: 202, body: { kind: 'processing', state: 'processing', retryable: true, retryAfterMs: 5000 } }
        }
        takenEmbyNames.add(desired.toLowerCase())
        liveEmbyNamesByUid.set(uid, desired)
        if (onFulfillmentExecHook) {
          await onFulfillmentExecHook(uid)
        }
        return {
          status: 200,
          body: {
            kind: 'succeeded',
            reference: `mc:monexus-prod:${uid}:${body.operationKey}`,
            embyUsername: desired,
          },
        }
      }
      if (path === '/internal/policy/apply') {
        const uid = Number(body.userId ?? 0)
        const ver = Number(body.policyVersion ?? 0)
        if (onPolicyApplyHook) {
          await onPolicyApplyHook(uid, ver)
        }
        if (incompleteReadinessOnce) {
          incompleteReadinessOnce = false
          // P1-2 test: omit appliedPolicyDigest -> MUST NOT be marked ready or consumed!
          return {
            status: 200,
            body: {
              ok: true,
              skipped: false,
              appliedPolicyVersion: ver,
              desiredPolicyVersion: ver,
              observedDisabled: false,
            },
          }
        }
        return {
          status: 200,
          body: {
            ok: true,
            skipped: false,
            appliedPolicyVersion: ver,
            desiredPolicyVersion: ver,
            appliedPolicyDigest: String(body.policyDigest ?? ''),
            observedDisabled: !body.allowed,
          },
        }
      }
      if (path === '/internal/notifications/enqueue') {
        return { status: 200, body: { ok: true, id: 1 } }
      }
      return { status: 404, body: { code: 'NOT_FOUND' } }
    })

    const sendBotV2 = async (path: string, body: Record<string, unknown>) => {
      const signed = prepareSignedJsonV2({ audience: 'media_bot', path, body, secret: TG_SECRET })
      return api
        .post(path)
        .set('content-type', 'application/json; charset=utf-8')
        .set('x-monexus-signature-version', signed.headers['x-monexus-signature-version'])
        .set('x-monexus-timestamp', signed.headers['x-monexus-timestamp'])
        .set('x-monexus-nonce', signed.headers['x-monexus-nonce'])
        .set('x-monexus-signature', signed.headers['x-monexus-signature'])
        .send(signed.body)
    }

    const bindUserViaOtp = async (userId: number, tgId: string, otp: string) => {
      await prisma.chatBindCode.create({
        data: {
          codeHash: createHash('sha256').update(otp, 'utf8').digest('hex'),
          platform: 'telegram',
          platformId: tgId,
          userId,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      })
      return sendBotV2('/api/bot/v2/media/bind/confirm', {
        platform: 'telegram',
        platformId: tgId,
        code: otp,
      })
    }

    try {
      ;(config as unknown as Record<string, unknown>).fakaBridge = {
        ...origFakaBridge,
        enabled: true,
        url: `${fakaOrigin}/plugin/faka-bridge/order-paid`,
        secret: fakaSecret,
        allowInsecureTargets: true,
        timeoutMs: 5000,
      }
      ;(config as unknown as Record<string, unknown>).xboardAccounts = {
        ...origXboardAccounts,
        instanceId,
      }
      ;(config as unknown as Record<string, unknown>).mediaPass = {
        ...config.mediaPass,
        enabled: true,
        coreUrl: stubCore.url,
        coreSecret: CORE_SECRET,
        allowHttp: true,
      }

      await prisma.xboardInstance.create({ data: { id: instanceId, origin: fakaOrigin } })
      const { merchant } = await createTestMerchant(`gift-merch-${Date.now()}@example.com`, 'merchant123', {
        status: 'active',
        name: 'Gift Test Shop',
      })
      const product = await createTestProduct('老母鸡套餐', 100, 10, ['slot-g1'], merchant.id)
      const subOffer = await prisma.offer.create({
        data: {
          productId: product.id,
          name: '老母鸡月付',
          price: 100,
          status: 'active',
          deliveryMode: 'instant_inventory',
          externalIntegration: 'faka_bridge',
          externalSku: 'chicken_30d',
          validityDays: 30,
        },
      })
      const quotaOffer = await prisma.offer.create({
        data: {
          productId: product.id,
          name: '扩容 +500GB',
          price: 50,
          status: 'active',
          deliveryMode: 'instant_inventory',
          externalIntegration: MEDIA_PASS_PROVIDER_ID,
          externalSku: 'media_quota_500g_30d',
          validityDays: 30,
        },
      })

      const createSubOrder = async (userId: number, expiresAt: Date, status: 'closed' | 'delivered' = 'closed') => {
        const order = await prisma.order.create({
          data: {
            userId,
            productId: product.id,
            offerId: subOffer.id,
            price: 100,
            status,
            externalFulfillmentProvider: 'faka_bridge',
          },
        })
        await prisma.deliveryRecord.create({
          data: {
            orderId: order.id,
            userId,
            productId: product.id,
            content: 'delivered',
            expiresAt,
          },
        })
        return order
      }

      // 1) Reproduces the UID-7 (`moyuan0115`) incident:
      // User binds TG BEFORE buying subscription -> negative check puts row in 5m cooldown ->
      // 2s later FakaBridge delivers subscription (inside cooldown & inside 15s Xboard snapshot cache!) ->
      // event-driven hook bumps generation, bypasses snapshot cache, grants pass in `awaiting_username`!
      const uXboard = await prisma.user.create({
        data: { email: `xb-live-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const expiredOrder = await createSubOrder(uXboard.id, new Date(Date.now() - 5 * DAY_MS))
      await prisma.xboardAccountLink.create({
        data: {
          userId: uXboard.id,
          instanceId,
          xboardUserId: '10001',
          currentEmail: uXboard.email,
          emailSnapshot: uXboard.email,
          sourceOrderId: expiredOrder.id,
          sourceExternalOrderNo: `ORD-${expiredOrder.id}`,
          status: 'active',
        },
      })
      xboardStatusByUser.set('10001', 'no_plan')

      const res1 = await bindUserViaOtp(uXboard.id, '91000001', '123456')
      expect(res1.status).toBe(200)
      expect(res1.body.eligibilityChecking).toBe(true)
      expect(res1.body.awaitingUsername).toBe(false)

      // Eligibility check #1 (generation 1): confirms ineligible -> cooldown
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      const checkAfterNeg = await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(checkAfterNeg.status).toBe('cooldown')
      expect(checkAfterNeg.generation).toBe(1)

      // Generation fencing + 15s snapshot cache bypass test:
      // Clear cache once so gen=2 makes a real HTTP probe (populating the 15s `no_plan` cache),
      // and DURING that HTTP call inject `faka_delivery` (gen=3) + flip Xboard to `active`!
      // Gen=2 MUST NOT overwrite gen=3 with `cooldown`, and gen=3 MUST bypass gen=2's fresh 15s cache!
      clearAccountQueryCachesForTests()
      let injectedFenceBump = false
      onXboardSubscriptionQuery = async xbUid => {
        if (xbUid === '10001' && !injectedFenceBump) {
          injectedFenceBump = true
          await prisma.$transaction(tx =>
            scheduleMediaGiftCheckIfTelegramBoundInTx(tx, uXboard.id, expiredOrder.id),
          )
        }
      }
      await prisma.mediaGiftEligibilityCheck.update({
        where: { userId: uXboard.id },
        data: { status: 'pending', generation: 2, nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      onXboardSubscriptionQuery = null
      xboardStatusByUser.set('10001', 'active')

      const checkAfterFence = await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(checkAfterFence.generation).toBe(3)
      expect(checkAfterFence.status).toBe('pending')
      expect(checkAfterFence.trigger).toBe('faka_delivery')

      // Now generation 3 runs -> bypasses 15s snapshot cache -> sees `active` -> grants `awaiting_username`!
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      const checkGranted = await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(checkGranted.status).toBe('granted')

      const claim1 = await prisma.mediaTgBindGiftClaim.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(claim1.telegramId).toBe('91000001')
      expect(claim1.qualifyingSource).toBe('xboard_live')

      const passAwait = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(passAwait.provisioningState).toBe('awaiting_username')
      expect(passAwait.embyUsername).toBeNull()

      // Deliver proactive `welcome_pick_username` notification
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(stubCore.calls.at(-1)).toMatchObject({
        path: '/internal/notifications/enqueue',
        body: { eventType: 'welcome_pick_username', userId: uXboard.id, telegramId: '91000001' },
      })

      // While `awaiting_username`, quota checkout preview is cleanly blocked
      const mediaProvider = createMediaPassProvider()
      const previewAwaitBlocked = await mediaProvider.checkout!.preview!({
        userId: uXboard.id,
        offer: {
          id: quotaOffer.id,
          productId: product.id,
          name: quotaOffer.name,
          price: quotaOffer.price,
          deliveryMode: quotaOffer.deliveryMode,
          externalIntegration: quotaOffer.externalIntegration,
          externalSku: quotaOffer.externalSku,
          validityDays: quotaOffer.validityDays,
        } as never,
        extensionInput: {},
        purchaseForm: [],
      })
      expect(previewAwaitBlocked.unpurchasableReason).toContain('首次用户名设置')

      // 2) Scheme A username validation & custom selection (`moyuan0115`)
      const badDigit = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: '12345678',
      })
      expect(badDigit.status).toBe(400)

      const badReserved = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: 'mn_7',
      })
      expect(badReserved.status).toBe(400)

      const setCustom = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: 'moyuan0115',
      })
      expect(setCustom.status).toBe(200)
      expect(setCustom.body).toMatchObject({
        ok: true,
        action: 'provisioning_started',
        embyUsername: 'moyuan0115',
        provisioningState: 'provisioning',
      })

      const outbox1 = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
        where: { passId: claim1.passId, eventType: 'provision_and_sync' },
      })
      expect(outbox1.status).toBe('pending')

      stubCore.calls.length = 0
      // Attempt 1 hits transient `processing` -> transitions to `retrying` and stays pending
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const outbox1After1 = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: outbox1.id } })
      expect(outbox1After1.status).toBe('pending')
      const passRetrying = await prisma.mediaPass.findUniqueOrThrow({ where: { id: claim1.passId } })
      expect(passRetrying.provisioningState).toBe('retrying')
      expect(stubCore.calls.map(c => c.path)).toEqual(['/internal/fulfillment/execute'])

      // P1-2: Incomplete readiness ack (missing appliedPolicyDigest) MUST retry instead of marking ready or consuming outbox!
      // Note: `/internal/fulfillment/execute` succeeds here and durably checkpoints `principalPreparedAt` (P0-3).
      stubCore.calls.length = 0
      incompleteReadinessOnce = true
      await prisma.mediaEntitlementOutbox.update({
        where: { id: outbox1.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(stubCore.calls.map(c => c.path)).toEqual([
        '/internal/fulfillment/execute',
        '/internal/policy/apply',
      ])
      expect(stubCore.calls[0].body).toMatchObject({
        operationKey: `tg_bind_gift:u${uXboard.id}:g1`,
        sku: 'media_pass_30d',
        desiredEmbyUsername: 'moyuan0115',
      })
      const outboxAfterIncomplete = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: outbox1.id } })
      expect(outboxAfterIncomplete.status).toBe('pending')
      expect(outboxAfterIncomplete.lastError).toBe('INCOMPLETE_READINESS_ACK')
      const passAfterIncomplete = await prisma.mediaPass.findUniqueOrThrow({ where: { id: claim1.passId } })
      expect(passAfterIncomplete.provisioningState).toBe('retrying')
      expect(passAfterIncomplete.principalPreparedAt).not.toBeNull()

      // Attempt 3 skips redundant `/execute` (principal already checkpointed!) and succeeds with full readiness ack -> `ready`!
      stubCore.calls.length = 0
      await prisma.mediaEntitlementOutbox.update({
        where: { id: outbox1.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const outbox1After2 = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: outbox1.id } })
      expect(outbox1After2.status).toBe('delivered')
      expect(stubCore.calls.map(c => c.path)).toEqual(['/internal/policy/apply'])
      expect(stubCore.calls[0].body).toMatchObject({
        userId: uXboard.id,
        allowed: true,
        policyVersion: 2,
      })

      const passReady = await prisma.mediaPass.findUniqueOrThrow({ where: { id: claim1.passId } })
      expect(passReady.provisioningState).toBe('ready')
      expect(passReady.embyUsername).toBe('moyuan0115')
      expect(passReady.readyAt).not.toBeNull()
      expect(passReady.lastAppliedPolicyVersion).toBe(2)

      // Deliver `provision_ready` card (triggers hidden initial password on media-bot side)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(stubCore.calls.at(-1)).toMatchObject({
        path: '/internal/notifications/enqueue',
        body: {
          eventType: 'provision_ready',
          userId: uXboard.id,
          embyUsername: 'moyuan0115',
          needsInitialPassword: true,
        },
      })

      // P0-2: MoNexus-authorized TG password reset endpoint verifies live binding + ready pass -> proxies to /internal/password/reset
      const pwResetRes = await sendBotV2('/api/bot/v2/media/password/reset', {
        platform: 'telegram',
        platformId: '91000001',
      })
      expect(pwResetRes.status).toBe(200)
      expect(pwResetRes.body).toMatchObject({ ok: true, embyUsername: 'moyuan0115', password: 'Ab3k9xP2mQ7n', sessionsRevoked: true })

      // Live rename on `ready` pass: same name -> unchanged; new name -> renamed; definite conflict -> clear pending;
      // P1-4 ambiguous 502 after Emby committed -> reconciles live name cleanly WITHOUT rolling back!
      const unchangedRes = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: 'MOYUAN0115',
      })
      expect(unchangedRes.status).toBe(200)
      expect(unchangedRes.body).toMatchObject({ action: 'unchanged', embyUsername: 'moyuan0115' })

      const renameOk = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: 'moyuan_vip',
      })
      expect(renameOk.status).toBe(200)
      expect(renameOk.body).toMatchObject({ action: 'renamed', embyUsername: 'moyuan_vip' })
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uXboard.id } })).embyUsername).toBe('moyuan_vip')

      renameFailTaken = true
      const renameRollback = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: 'someone_else',
      })
      renameFailTaken = false
      expect(renameRollback.status).toBe(409)
      const passAfterFailRename = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(passAfterFailRename.embyUsername).toBe('moyuan_vip')
      expect(passAfterFailRename.pendingRenameUsername).toBeNull()

      renameAmbiguousDropOnce = true
      const renameAmbigRecovered = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000001',
        mode: 'custom',
        username: 'moyuan_reconciled',
      })
      expect(renameAmbigRecovered.status).toBe(200)
      expect(renameAmbigRecovered.body).toMatchObject({ action: 'renamed', embyUsername: 'moyuan_reconciled' })
      const passAfterAmbigRename = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uXboard.id } })
      expect(passAfterAmbigRename.embyUsername).toBe('moyuan_reconciled')
      expect(passAfterAmbigRename.pendingRenameUsername).toBeNull()

      // 3) Anti-abuse: unbind uXboard & rebind same user to NEW TG ID -> NO second gift!
      await prisma.chatBinding.deleteMany({ where: { userId: uXboard.id } })
      const resRebindUser = await bindUserViaOtp(uXboard.id, '91000002', '234567')
      expect(resRebindUser.status).toBe(200)
      expect(resRebindUser.body.eligibilityChecking).toBe(false)

      // Anti-abuse + P2-1: DIFFERENT active subscriber binds SAME used TG ID ('91000001') -> `skipped_tg_claimed`,
      // then unbinds and binds a FRESH TG ID ('91000099') -> eligibility re-opens cleanly and grants pass!
      const uSecond = await prisma.user.create({
        data: { email: `tg-reuse-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uSecond.id, new Date(Date.now() + 20 * DAY_MS))
      const resReuseTg = await bindUserViaOtp(uSecond.id, '91000001', '345678')
      expect(resReuseTg.status).toBe(200)
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await prisma.mediaPass.findUnique({ where: { userId: uSecond.id } })).toBeNull()
      expect((await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uSecond.id } })).status).toBe('skipped_tg_claimed')

      await prisma.chatBinding.deleteMany({ where: { userId: uSecond.id } })
      const resFreshTg = await bindUserViaOtp(uSecond.id, '91000099', '345679')
      expect(resFreshTg.status).toBe(200)
      expect(resFreshTg.body.eligibilityChecking).toBe(true)
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uSecond.id } })).provisioningState).toBe('awaiting_username')
      // P1-3: Custom username hits USERNAME_TAKEN in background -> repicks NEW custom username with `g2` (NO 409 OPERATION_CONFLICT!)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true) // welcome_pick_username
      const firstCustomPick = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000099',
        mode: 'custom',
        username: 'raced_custom',
      })
      expect(firstCustomPick.status).toBe(200)
      customExecTakenOnce = true
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uSecond.id } })).provisioningState).toBe('awaiting_username')
      expect(await runMediaEntitlementOutboxOnce()).toBe(true) // welcome_repick
      const secondCustomPick = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000099',
        mode: 'custom',
        username: 'repicked_ok',
      })
      expect(secondCustomPick.status).toBe(200)
      stubCore.calls.length = 0
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(stubCore.calls[0].body).toMatchObject({
        operationKey: `tg_bind_gift:u${uSecond.id}:g2`,
        desiredEmbyUsername: 'repicked_ok',
      })
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uSecond.id } })).provisioningState).toBe('ready')
      expect(await runMediaEntitlementOutboxOnce()).toBe(true) // provision_ready

      // 4) Local active faka_bridge fallback (Xboard down) + non-blocking /entitlements fallback +
      //    case-insensitive PG duplicate rejection + collision-free auto-gen + background USERNAME_TAKEN rotation!
      failXboard = true
      clearAccountQueryCachesForTests()
      const uAlreadyBound = await prisma.user.create({
        data: { email: `already-bound-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uAlreadyBound.id, new Date(Date.now() + 15 * DAY_MS), 'delivered')
      await prisma.chatBinding.create({
        data: { platform: 'telegram', platformId: '91000003', userId: uAlreadyBound.id },
      })

      const ent1 = await sendBotV2('/api/bot/v2/media/entitlements', {
        platform: 'telegram',
        platformId: '91000003',
      })
      expect(ent1.status).toBe(200)
      expect(ent1.body.eligibilityChecking).toBe(true)
      expect(ent1.body.pass).toBeNull()

      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      const claimFallback = await prisma.mediaTgBindGiftClaim.findUniqueOrThrow({ where: { userId: uAlreadyBound.id } })
      expect(claimFallback.qualifyingSource).toBe('local_order')

      // Duplicate of uXboard's `moyuan_reconciled` (different case) MUST be rejected with 409!
      const dupCustom = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000003',
        mode: 'custom',
        username: 'MOYUAN_RECONCILED',
      })
      expect(dupCustom.status).toBe(409)

      // One-tap auto-generate with 2 pre-check collisions -> rotates cleanly to a guaranteed-unique `mv_xxxxxx`
      autoCheckRejectsRemaining = 2
      const autoSet = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000003',
        mode: 'auto',
      })
      expect(autoSet.status).toBe(200)
      const firstAutoName = String(autoSet.body.embyUsername)
      expect(firstAutoName).toMatch(/^mv_[a-z2-9]{6}$/)
      expect(autoCheckRejectsRemaining).toBe(0)

      // Drain welcome_pick_username outbox first, then simulate background Emby USERNAME_TAKEN race on auto-gen!
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      autoExecTakenOnce = true
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const rotatedPass = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uAlreadyBound.id } })
      expect(rotatedPass.embyUsername).toMatch(/^mv_[a-z2-9]{6}$/)
      expect(rotatedPass.embyUsername).not.toBe(firstAutoName)

      // Next outbox step completes with the rotated username -> `ready`!
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const autoReadyPass = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uAlreadyBound.id } })
      expect(autoReadyPass.provisioningState).toBe('ready')
      // Drain `provision_ready`
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)

      // 5) Structured `needs_manual` immediate alert (no 20x silent retry!)
      const uManual = await prisma.user.create({
        data: { email: `manual-alert-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uManual.id, new Date(Date.now() + 20 * DAY_MS))
      await bindUserViaOtp(uManual.id, '91000010', '101010')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true) // welcome_pick_username
      const setManual = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000010',
        mode: 'custom',
        username: 'manual_case',
      })
      expect(setManual.status).toBe(200)
      manualErrorUserId = uManual.id
      stubCore.calls.length = 0
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const manualPass = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uManual.id } })
      expect(manualPass.provisioningState).toBe('needs_manual')
      expect(manualPass.provisioningErrorCode).toBe('OWNER_MARKER_CONFLICT')
      expect(manualPass.adminAlertedAt).not.toBeNull()
      // Drain `provision_failed` alert
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(stubCore.calls.at(-1)).toMatchObject({
        path: '/internal/notifications/enqueue',
        body: { eventType: 'provision_failed', userId: uManual.id, code: 'OWNER_MARKER_CONFLICT', needsManual: true },
      })
      manualErrorUserId = -1

      // P1-6: Operator recovery (`reconcileMediaPasses` with redriveFailedOutbox) calls `/internal/fulfillment/recover`,
      // resets `needs_manual` -> `retrying`, and converges pass to `ready` cleanly!
      stubCore.calls.length = 0
      const recManual = await reconcileMediaPasses({ userId: uManual.id, redriveFailedOutbox: true })
      expect(recManual.redrivenOutbox).toBeGreaterThanOrEqual(1)
      expect(stubCore.calls.some(c => c.path === '/internal/fulfillment/recover')).toBe(true)
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uManual.id } })).provisioningState).toBe('retrying')
      // Drain redriven provision_and_sync + reconcile policy_sync + provision_ready
      while (await runMediaEntitlementOutboxOnce()) { /* drain */ }
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uManual.id } })).provisioningState).toBe('ready')

      // 6) Existing MediaPass holder (e.g. legacy pass) is SKIPPED (no +30d stacking)
      const uExistingPass = await prisma.user.create({
        data: { email: `has-pass-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uExistingPass.id, new Date(Date.now() + 25 * DAY_MS))
      const { pass: origPass } = await prisma.$transaction(tx =>
        grantLegacyPassInTx(tx, { userId: uExistingPass.id, durationDays: 30, operationKey: `legacy-${uExistingPass.id}` }),
      )
      const resHasPass = await bindUserViaOtp(uExistingPass.id, '91000004', '456789')
      expect(resHasPass.status).toBe(200)
      expect(resHasPass.body.eligibilityChecking).toBe(false)
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect((await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uExistingPass.id } })).status).toBe('skipped_existing_pass')
      const passAfter = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uExistingPass.id } })
      expect(passAfter.expiresAt?.toISOString()).toBe(origPass.expiresAt?.toISOString())
      expect(await prisma.mediaTgBindGiftClaim.findUnique({ where: { userId: uExistingPass.id } })).toBeNull()

      // 7) Clean Xboard `expired` status on linked account -> NOT eligible (even if local order expiresAt not yet passed)
      failXboard = false
      clearAccountQueryCachesForTests()
      const uExpiredXb = await prisma.user.create({
        data: { email: `xb-expired-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const linkedOrder = await createSubOrder(uExpiredXb.id, new Date(Date.now() + 10 * DAY_MS))
      await prisma.xboardAccountLink.create({
        data: {
          userId: uExpiredXb.id,
          instanceId,
          xboardUserId: '10002',
          currentEmail: uExpiredXb.email,
          emailSnapshot: uExpiredXb.email,
          sourceOrderId: linkedOrder.id,
          sourceExternalOrderNo: `ORD-${linkedOrder.id}`,
          status: 'active',
        },
      })
      xboardStatusByUser.set('10002', 'expired')
      await bindUserViaOtp(uExpiredXb.id, '91000005', '567890')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await prisma.mediaPass.findUnique({ where: { userId: uExpiredXb.id } })).toBeNull()
      expect((await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uExpiredXb.id } })).status).toBe('cooldown')

      // 8) Security race: user banned BEFORE `provision_and_sync` delivers -> NEVER applies stale allowed=true & NEVER marks `ready`!
      const uBannedRace = await prisma.user.create({
        data: { email: `ban-race-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const admin = await prisma.user.create({
        data: { email: `ban-admin-${Date.now()}@example.com`, password: 'hash', status: 'active', role: 'admin', emailVerified: new Date() },
      })
      await prisma.adminAuthorization.create({ data: { userId: admin.id, tier: 'super', version: 1 } })
      await createSubOrder(uBannedRace.id, new Date(Date.now() + 20 * DAY_MS))
      await bindUserViaOtp(uBannedRace.id, '91000006', '678901')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      const setRace = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000006',
        mode: 'custom',
        username: 'ban_race_user',
      })
      expect(setRace.status).toBe(200)

      // Clear earlier pending outbox rows so only uBannedRace's outbox items run next
      await prisma.mediaEntitlementOutbox.updateMany({
        where: {
          OR: [
            { pass: { userId: { not: uBannedRace.id } } },
            { eventType: 'welcome_pick_username' },
          ],
          status: 'pending',
        },
        data: { status: 'delivered' },
      })
      stubCore.calls.length = 0

      // Ban user before `provision_and_sync` (v2) executes -> creates v3 `policy_sync` with accountBanned=true
      await createBan(admin.id, uBannedRace.id, randomUUID(), {
        reasonCode: 'abuse',
        reason: 'security race test',
        expiresAt: null,
      })

      // Barrier: even if `provision_and_sync` is backed off while v3 `policy_sync` is due NOW, worker MUST NOT claim v3 before v2!
      await prisma.mediaEntitlementOutbox.updateMany({
        where: { pass: { userId: uBannedRace.id }, eventType: 'provision_and_sync' },
        data: { nextAttemptAt: new Date(Date.now() + 60_000) },
      })
      expect(await runMediaEntitlementOutboxOnce()).toBe(false)

      // Once v2 becomes due, v2 provisions Emby (disabled), skips stale v2 policy, and resets v3 nextAttemptAt -> v3 runs next!
      await prisma.mediaEntitlementOutbox.updateMany({
        where: { pass: { userId: uBannedRace.id }, eventType: 'provision_and_sync' },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      })
      await prisma.mediaEntitlementOutbox.updateMany({
        where: { pass: { userId: uBannedRace.id }, eventType: 'policy_sync' },
        data: { nextAttemptAt: new Date(Date.now() + 60_000) },
      })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)

      const policyCallsForBanned = stubCore.calls.filter(
        c => c.path === '/internal/policy/apply' && Number(c.body.userId) === uBannedRace.id,
      )
      expect(policyCallsForBanned.length).toBe(1)
      expect(policyCallsForBanned[0].body).toMatchObject({
        allowed: false,
        accountBanned: true,
        policyVersion: 3,
      })
      const bannedPass = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uBannedRace.id } })
      expect(bannedPass.provisioningState).not.toBe('ready')

      // P0-3 deterministic mid-flight ban race A: ban commits AFTER `/internal/fulfillment/execute` succeeds
      // and BEFORE `/internal/policy/apply` is dispatched -> authoritative preflight MUST skip v2 allowed=true!
      const uMidBanA = await prisma.user.create({
        data: { email: `mid-ban-a-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uMidBanA.id, new Date(Date.now() + 20 * DAY_MS))
      await bindUserViaOtp(uMidBanA.id, '91000012', '121212')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true) // welcome_pick_username
      await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000012',
        mode: 'custom',
        username: 'mid_ban_a_user',
      })
      stubCore.calls.length = 0
      onFulfillmentExecHook = async uid => {
        if (uid === uMidBanA.id) {
          await createBan(admin.id, uMidBanA.id, randomUUID(), {
            reasonCode: 'abuse',
            reason: 'mid-flight ban right before policy_apply',
            expiresAt: null,
          })
        }
      }
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      onFulfillmentExecHook = null
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const midACalls = stubCore.calls.filter(c => c.path === '/internal/policy/apply' && Number(c.body.userId) === uMidBanA.id)
      expect(midACalls.length).toBe(1)
      expect(midACalls[0].body).toMatchObject({ allowed: false, accountBanned: true, policyVersion: 3 })
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uMidBanA.id } })).provisioningState).not.toBe('ready')

      // P0-3 deterministic mid-flight ban race B: ban commits DURING `/internal/policy/apply` HTTP round-trip ->
      // completion tx MUST NOT mark `ready` or emit `provision_ready`, and immediately dispatches v3 allowed=false!
      const uMidBanB = await prisma.user.create({
        data: { email: `mid-ban-b-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uMidBanB.id, new Date(Date.now() + 20 * DAY_MS))
      await bindUserViaOtp(uMidBanB.id, '91000013', '131313')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true) // welcome_pick_username
      await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '91000013',
        mode: 'custom',
        username: 'mid_ban_b_user',
      })
      stubCore.calls.length = 0
      let injectedBanB = false
      onPolicyApplyHook = async (uid, ver) => {
        if (uid === uMidBanB.id && ver === 2 && !injectedBanB) {
          injectedBanB = true
          await createBan(admin.id, uMidBanB.id, randomUUID(), {
            reasonCode: 'abuse',
            reason: 'in-flight ban during policy_apply HTTP',
            expiresAt: null,
          })
        }
      }
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      onPolicyApplyHook = null
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uMidBanB.id } })).provisioningState).not.toBe('ready')
      expect(await prisma.mediaEntitlementOutbox.count({ where: { pass: { userId: uMidBanB.id }, eventType: 'provision_ready' } })).toBe(0)
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const midBLast = stubCore.calls.filter(c => c.path === '/internal/policy/apply' && Number(c.body.userId) === uMidBanB.id).at(-1)
      expect(midBLast?.body).toMatchObject({ allowed: false, accountBanned: true, policyVersion: 3 })

      // 9) Ban while still `awaiting_username` MUST NOT enqueue a spurious `policy_sync` (no Emby principal exists!)
      const uBanAwait = await prisma.user.create({
        data: { email: `ban-await-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uBanAwait.id, new Date(Date.now() + 20 * DAY_MS))
      await bindUserViaOtp(uBanAwait.id, '91000011', '111222')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      await createBan(admin.id, uBanAwait.id, randomUUID(), {
        reasonCode: 'abuse',
        reason: 'ban before username picked',
        expiresAt: null,
      })
      const spuriousSync = await prisma.mediaEntitlementOutbox.count({
        where: { pass: { userId: uBanAwait.id }, eventType: 'policy_sync' },
      })
      expect(spuriousSync).toBe(0)

      // 10) Blocked Xboard link, revoked FakaBridgeTask, and skipWelcomeGift are excluded cleanly
      const uBlockedLink = await prisma.user.create({
        data: { email: `blocked-link-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const blockedOrder = await createSubOrder(uBlockedLink.id, new Date(Date.now() + 20 * DAY_MS))
      await prisma.xboardAccountLink.create({
        data: {
          userId: uBlockedLink.id,
          instanceId,
          xboardUserId: '10099',
          currentEmail: uBlockedLink.email,
          emailSnapshot: uBlockedLink.email,
          sourceOrderId: blockedOrder.id,
          sourceExternalOrderNo: `ORD-${blockedOrder.id}`,
          status: 'blocked',
          blockReason: 'ownership_conflict',
        },
      })
      await bindUserViaOtp(uBlockedLink.id, '91000007', '789012')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await prisma.mediaPass.findUnique({ where: { userId: uBlockedLink.id } })).toBeNull()

      const uRevokedTask = await prisma.user.create({
        data: { email: `revoked-task-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const revokedOrder = await createSubOrder(uRevokedTask.id, new Date(Date.now() + 20 * DAY_MS))
      await prisma.fakaBridgeTask.create({
        data: {
          orderId: revokedOrder.id,
          status: 'succeeded',
          requestOrderNo: `MN-${revokedOrder.id}`,
          emailSnapshot: uRevokedTask.email,
          skuSnapshot: 'chicken_30d',
          revokeStatus: 'succeeded',
          revokedAt: new Date(),
        },
      })
      await bindUserViaOtp(uRevokedTask.id, '91000008', '890123')
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await prisma.mediaPass.findUnique({ where: { userId: uRevokedTask.id } })).toBeNull()

      // skipWelcomeGift=true on /entitlements skips fallback eligibility scheduling
      const uSkip = await prisma.user.create({
        data: { email: `skip-gift-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await createSubOrder(uSkip.id, new Date(Date.now() + 20 * DAY_MS))
      await prisma.chatBinding.create({
        data: { platform: 'telegram', platformId: '91000009', userId: uSkip.id },
      })
      const entSkipped = await sendBotV2('/api/bot/v2/media/entitlements', {
        platform: 'telegram',
        platformId: '91000009',
        skipWelcomeGift: true,
      })
      expect(entSkipped.status).toBe(200)
      expect(entSkipped.body.eligibilityChecking).toBe(false)
      expect(await prisma.mediaGiftEligibilityCheck.findUnique({ where: { userId: uSkip.id } })).toBeNull()
    } finally {
      await stubCore.close()
      await new Promise<void>(resolve => stubFaka.close(() => resolve()))
    }
  })

  it('covers Round-2 P0/P1/P2 fixes: initial password auth, lost-apply ban race, atomic per-pass leases, skipped digest retry, rename fencing, paid-vs-gift lock, expired welcome recovery, paid needs_manual recovery, terminal alert dedup, and cross-column username race', async () => {
    let applyMode: 'ok' | 'drop_after_ban' | 'skipped_missing_digest' | 'skipped_wrong_digest' | 'delay_rename_race' | 'same_gen_rename_race' | 'fail_500' = 'ok'
    let banTargetUserId = -1
    let renameRaceUserId = -1
    let sameGenRenameUserId = -1
    let loseLeaseExecUserId = -1
    let failPaidWithoutEffectUserId = -1
    let unbindDuringPasswordRpcUid = -1
    let reconcileCollisionUserId = -1
    let paidManualFixed = false
    const liveNames = new Map<number, string>()
    let adminId = 0

    const stubCore = await startStubMediaCore(async (path, body) => {
      if (path === '/internal/username/check') {
        return { status: 200, body: { available: true } }
      }
      if (path === '/internal/principal/status') {
        const uid = Number(body.userId ?? 0)
        const name = liveNames.get(uid)
        return {
          status: 200,
          body: name
            ? { provisioned: true, liveSynced: true, embyUsername: name, appliedPolicyVersion: 2, desiredPolicyVersion: 2 }
            : { provisioned: false },
        }
      }
      if (path === '/internal/principal/rename') {
        const uid = Number(body.userId ?? 0)
        const nextName = String(body.newUsername ?? '')
        liveNames.set(uid, nextName)
        return { status: 200, body: { ok: true, embyUsername: nextName } }
      }
      if (path === '/internal/password/initial') {
        const uid = Number(body.userId ?? 0)
        if (uid === unbindDuringPasswordRpcUid) {
          await prisma.chatBinding.deleteMany({ where: { platform: 'telegram', userId: uid } })
        }
        if (String(body.eventId) === 'ev-already-used') {
          return { status: 200, body: { ok: false, code: 'INITIAL_PASSWORD_ALREADY_ISSUED', embyUsername: liveNames.get(uid) ?? `mn_${uid}` } }
        }
        return {
          status: 200,
          body: { ok: true, embyUsername: liveNames.get(uid) ?? `mn_${uid}`, password: 'InitPw!77889', sessionsRevoked: true },
        }
      }
      if (path === '/internal/password/reset') {
        const uid = Number(body.userId ?? 0)
        if (uid === unbindDuringPasswordRpcUid) {
          await prisma.chatBinding.deleteMany({ where: { platform: 'telegram', userId: uid } })
        }
        return {
          status: 200,
          body: { ok: true, embyUsername: liveNames.get(uid) ?? `mn_${uid}`, password: 'ResetPw!88990', sessionsRevoked: true },
        }
      }
      if (path === '/internal/fulfillment/execute') {
        const uid = Number((body.subject as { userId: number }).userId)
        const desired = typeof body.desiredEmbyUsername === 'string' && body.desiredEmbyUsername
          ? body.desiredEmbyUsername
          : `mn_${uid}`
        if (uid === failPaidWithoutEffectUserId) {
          return {
            status: 200,
            body: { kind: 'failed_without_effect', code: 'REMOTE_REJECTED', reference: `fail:${body.operationKey}` },
          }
        }
        if (uid === reconcileCollisionUserId) {
          return {
            status: 200,
            body: { kind: 'failed_without_effect', code: 'USERNAME_TAKEN', reference: `fail:${body.operationKey}` },
          }
        }
        if (uid === loseLeaseExecUserId) {
          await prisma.mediaEntitlementOutbox.updateMany({
            where: { pass: { userId: uid }, eventType: 'provision_and_sync', status: 'pending' },
            data: { leaseToken: 'stolen-by-other-worker' },
          })
        }
        if (String(body.operationKey ?? '').startsWith('MN-media_pass-') && !paidManualFixed) {
          return {
            status: 200,
            body: {
              kind: 'processing',
              state: 'needs_manual',
              stage: 'emby_libraries',
              code: 'EMBY_LIBRARY_CONFLICT',
              retryable: false,
              retryAfterMs: 30000,
            },
          }
        }
        liveNames.set(uid, desired)
        return {
          status: 200,
          body: { kind: 'succeeded', reference: `mc:monexus-prod:${uid}:${body.operationKey}`, embyUsername: desired },
        }
      }
      if (path === '/internal/fulfillment/recover') {
        paidManualFixed = true
        return { status: 200, body: { ok: true, recovered: true, operationResult: { kind: 'succeeded' } } }
      }
      if (path === '/internal/fulfillment/query') {
        const opKey = String(body.operationKey ?? '')
        if (!paidManualFixed) {
          return {
            status: 200,
            body: { kind: 'processing', state: 'needs_manual', code: 'EMBY_LIBRARY_CONFLICT', retryable: false, retryAfterMs: 30000 },
          }
        }
        return {
          status: 200,
          body: { kind: 'succeeded', reference: `mc:monexus-prod:recovered:${opKey}`, embyUsername: 'paid_recovered_user' },
        }
      }
      if (path === '/internal/policy/apply') {
        const uid = Number(body.userId ?? 0)
        const ver = Number(body.policyVersion ?? 0)
        if (applyMode === 'drop_after_ban' && uid === banTargetUserId && ver === 2) {
          await createBan(adminId, uid, randomUUID(), {
            reasonCode: 'abuse',
            reason: 'lost apply response ban race',
            expiresAt: null,
          })
          return { status: 502, body: { code: 'GATEWAY_TIMEOUT' } }
        }
        if (applyMode === 'skipped_missing_digest') {
          applyMode = 'ok'
          return {
            status: 200,
            body: {
              ok: true,
              skipped: true,
              appliedPolicyVersion: ver,
              desiredPolicyVersion: ver,
              observedDisabled: false,
            },
          }
        }
        if (applyMode === 'skipped_wrong_digest') {
          applyMode = 'ok'
          return {
            status: 200,
            body: {
              ok: true,
              skipped: true,
              appliedPolicyVersion: ver,
              desiredPolicyVersion: ver,
              appliedPolicyDigest: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
              observedDisabled: false,
            },
          }
        }
        if (applyMode === 'delay_rename_race' && uid === renameRaceUserId) {
          applyMode = 'ok'
          const oldName = liveNames.get(uid) ?? `mn_${uid}`
          // Complete a live rename while this policy_sync response is in flight!
          await setOrRenameEmbyUsername({ userId: uid, mode: 'custom', username: 'brand_new_name' })
          return {
            status: 200,
            body: {
              ok: true,
              skipped: false,
              embyUsername: oldName, // stale pre-rename username in delayed response!
              appliedPolicyVersion: ver,
              desiredPolicyVersion: ver,
              appliedPolicyDigest: String(body.policyDigest ?? ''),
              observedDisabled: !body.allowed,
            },
          }
        }
        if (applyMode === 'same_gen_rename_race' && uid === sameGenRenameUserId) {
          applyMode = 'ok'
          // Simulate rename completing WITHOUT incrementing renameGeneration (same generation as pre-call snapshot)
          await prisma.mediaPass.update({
            where: { userId: uid },
            data: { embyUsername: 'completed_same_gen', pendingRenameUsername: null, pendingRenameStartedAt: null },
          })
          return {
            status: 200,
            body: {
              ok: true,
              skipped: false,
              embyUsername: 'old_same_gen',
              appliedPolicyVersion: ver,
              desiredPolicyVersion: ver,
              appliedPolicyDigest: String(body.policyDigest ?? ''),
              observedDisabled: !body.allowed,
            },
          }
        }
        if (applyMode === 'fail_500') {
          return { status: 500, body: { code: 'CORE_DOWN' } }
        }
        return {
          status: 200,
          body: {
            ok: true,
            skipped: false,
            embyUsername: liveNames.get(uid) ?? `mn_${uid}`,
            appliedPolicyVersion: ver,
            desiredPolicyVersion: ver,
            appliedPolicyDigest: String(body.policyDigest ?? ''),
            observedDisabled: !body.allowed,
          },
        }
      }
      if (path === '/internal/notifications/enqueue') {
        return { status: 200, body: { ok: true, created: true } }
      }
      return { status: 404, body: { code: 'NOT_FOUND' } }
    })

    const sendBotV2 = async (path: string, body: Record<string, unknown>) => {
      const signed = prepareSignedJsonV2({ audience: 'media_bot', path, body, secret: TG_SECRET })
      return api
        .post(path)
        .set('content-type', 'application/json; charset=utf-8')
        .set('x-monexus-signature-version', signed.headers['x-monexus-signature-version'])
        .set('x-monexus-timestamp', signed.headers['x-monexus-timestamp'])
        .set('x-monexus-nonce', signed.headers['x-monexus-nonce'])
        .set('x-monexus-signature', signed.headers['x-monexus-signature'])
        .send(signed.body)
    }

    try {
      ;(config as unknown as Record<string, unknown>).mediaPass = {
        ...config.mediaPass,
        enabled: true,
        coreUrl: stubCore.url,
        coreSecret: CORE_SECRET,
        allowHttp: true,
      }
      const admin = await prisma.user.create({
        data: { email: `r2-admin-${Date.now()}@example.com`, password: 'hash', status: 'active', role: 'admin', emailVerified: new Date() },
      })
      adminId = admin.id
      await prisma.adminAuthorization.create({ data: { userId: admin.id, tier: 'super', version: 1 } })

      // A) P0-2: /api/bot/v2/media/password/initial requires live binding + non-banned + ready pass!
      const uInit = await prisma.user.create({
        data: { email: `r2-init-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await prisma.$transaction(tx => grantLegacyPassInTx(tx, { userId: uInit.id, durationDays: 30, operationKey: `leg-${uInit.id}` }))
      await prisma.mediaPass.update({ where: { userId: uInit.id }, data: { embyUsername: 'init_user' } })
      liveNames.set(uInit.id, 'init_user')
      const unboundInit = await sendBotV2('/api/bot/v2/media/password/initial', {
        platform: 'telegram',
        platformId: '92000001',
        eventId: 'ev-init-1',
      })
      expect(unboundInit.status).toBe(403)

      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000001', userId: uInit.id } })
      const okInit = await sendBotV2('/api/bot/v2/media/password/initial', {
        platform: 'telegram',
        platformId: '92000001',
        eventId: 'ev-init-1',
      })
      expect(okInit.status).toBe(200)
      expect(okInit.body).toMatchObject({ ok: true, embyUsername: 'init_user', password: 'InitPw!77889' })

      const usedInit = await sendBotV2('/api/bot/v2/media/password/initial', {
        platform: 'telegram',
        platformId: '92000001',
        eventId: 'ev-already-used',
      })
      expect(usedInit.status).toBe(200)
      expect(usedInit.body).toMatchObject({ ok: false, code: 'INITIAL_PASSWORD_ALREADY_ISSUED' })

      // R4 P1-1 + R5 P2-1: Unbind occurring DURING the media-core RPC MUST suppress BOTH password AND already-issued metadata (403)!
      unbindDuringPasswordRpcUid = uInit.id
      const unbindInitial = await sendBotV2('/api/bot/v2/media/password/initial', {
        platform: 'telegram',
        platformId: '92000001',
        eventId: 'ev-init-race',
      })
      expect(unbindInitial.status).toBe(403)
      expect(unbindInitial.body.password).toBeUndefined()

      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000001', userId: uInit.id } })
      const unbindAlreadyIssued = await sendBotV2('/api/bot/v2/media/password/initial', {
        platform: 'telegram',
        platformId: '92000001',
        eventId: 'ev-already-used',
      })
      expect(unbindAlreadyIssued.status).toBe(403)
      expect(unbindAlreadyIssued.body.embyUsername).toBeUndefined()

      const rebindInit = await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000001', userId: uInit.id } })
      const unbindReset = await sendBotV2('/api/bot/v2/media/password/reset', {
        platform: 'telegram',
        platformId: '92000001',
      })
      unbindDuringPasswordRpcUid = -1
      expect(unbindReset.status).toBe(403)
      expect(unbindReset.body.password).toBeUndefined()

      // R5 P2-3: /username/set enforces expectedBindingId & expectedAction (old onboard flow cannot rename a ready pass!)
      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000001', userId: uInit.id } })
      const wrongBindingSet = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '92000001',
        mode: 'custom',
        username: 'other_account_name',
        expectedBindingId: rebindInit.id, // old deleted bindingId!
        expectedAction: 'onboard',
      })
      expect(wrongBindingSet.status).toBe(403)
      const wrongActionSet = await sendBotV2('/api/bot/v2/media/username/set', {
        platform: 'telegram',
        platformId: '92000001',
        mode: 'custom',
        username: 'other_account_name',
        expectedAction: 'onboard',
      })
      expect(wrongActionSet.status).toBe(409)

      // B) P0-3 + R3 P2-3: Lost `/internal/policy/apply` response after mid-flight ban ->
      //    seed active grant so the initial apply genuinely sends `allowed: true` (v2),
      //    provision_and_sync already persisted principalPreparedAt, catch handler supersedes it with ZERO backoff,
      //    and newer ban policy_sync executes IMMEDIATELY on the very next step!
      const uLostBan = await prisma.user.create({
        data: { email: `r2-lostban-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const lostBanPass = await prisma.mediaPass.create({
        data: {
          userId: uLostBan.id,
          lifecycleState: 'active',
          provisioningState: 'awaiting_username',
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementGrant.create({
        data: {
          passId: lostBanPass.id,
          operationKey: `tg_bind_gift:u${uLostBan.id}`,
          kind: 'pass_days',
          skuSnapshot: 'media_pass_30d',
          durationDays: 30,
          quotaBytes: 0n,
          effectiveAt: new Date(),
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 30 * DAY_MS),
          grantSequence: 1,
          status: 'active',
          source: 'tg_bind_gift',
        },
      })
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })
      await setOrRenameEmbyUsername({ userId: uLostBan.id, mode: 'custom', username: 'lost_ban_u' })
      banTargetUserId = uLostBan.id
      applyMode = 'drop_after_ban'
      stubCore.calls.length = 0
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      applyMode = 'ok'
      const firstAppliedForLostBan = stubCore.calls.find(
        c => c.path === '/internal/policy/apply' && Number(c.body.userId) === uLostBan.id,
      )
      expect(firstAppliedForLostBan?.body).toMatchObject({ allowed: true, policyVersion: 2 })
      const lostProvOutbox = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
        where: { pass: { userId: uLostBan.id }, eventType: 'provision_and_sync' },
      })
      expect(lostProvOutbox.status).toBe('delivered')
      expect(lostProvOutbox.lastError).toBe('SUPERSEDED_BY_NEWER_POLICY')
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uLostBan.id } })).principalPreparedAt).not.toBeNull()
      // Immediate next claim MUST execute the v3 ban policy_sync without any 900s backoff!
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const banApply = stubCore.calls.filter(c => c.path === '/internal/policy/apply' && Number(c.body.userId) === uLostBan.id).at(-1)
      expect(banApply?.body).toMatchObject({ allowed: false, accountBanned: true, policyVersion: 3 })

      // B2) R3 P1-3: Lost outbox lease during `/execute` MUST abort preflight with ZERO
      //     `principalPreparedAt` write and ZERO `/internal/policy/apply` dispatch!
      const uLostLease = await prisma.user.create({
        data: { email: `r3-lostlease-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const lostLeasePass = await prisma.mediaPass.create({
        data: {
          userId: uLostLease.id,
          lifecycleState: 'active',
          provisioningState: 'provisioning',
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `lost-lease-${Date.now()}`,
          passId: lostLeasePass.id,
          policyVersion: 1,
          eventType: 'provision_and_sync',
          payload: {
            serviceNamespace: config.mediaPass.namespace,
            userId: uLostLease.id,
            operationKey: `tg_bind_gift:u${uLostLease.id}:g1`,
            sku: 'media_pass_30d',
            allowed: true,
            accountBanned: false,
            lifecycleState: 'active',
            expiresAt: lostLeasePass.expiresAt!.toISOString(),
            graceUntil: null,
            baseQuotaBytes: BASE_QUOTA.toString(),
            effectiveQuotaBytes: BASE_QUOTA.toString(),
            purgeGeneration: 0,
          },
        },
      })
      loseLeaseExecUserId = uLostLease.id
      stubCore.calls.length = 0
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      loseLeaseExecUserId = -1
      expect(stubCore.calls.map(c => c.path)).toEqual(['/internal/fulfillment/execute'])
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: lostLeasePass.id } })).principalPreparedAt).toBeNull()
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: lostLeasePass.id }, data: { status: 'delivered', leaseUntil: null } })

      // C) P1-1: Atomic per-pass lease serialization across two concurrent PG connections!
      const uConc = await prisma.user.create({
        data: { email: `r2-conc-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const passConc = await prisma.mediaPass.create({
        data: {
          userId: uConc.id,
          lifecycleState: 'active',
          provisioningState: 'ready',
          principalPreparedAt: new Date(),
          readyAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 2,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })
      await prisma.mediaEntitlementOutbox.createMany({
        data: [
          {
            eventId: `conc-1-${Date.now()}`,
            passId: passConc.id,
            policyVersion: 1,
            eventType: 'policy_sync',
            payload: { userId: uConc.id, allowed: true, accountBanned: false },
          },
          {
            eventId: `conc-2-${Date.now()}`,
            passId: passConc.id,
            policyVersion: 2,
            eventType: 'policy_sync',
            payload: { userId: uConc.id, allowed: true, accountBanned: false },
          },
        ],
      })
      const [claimA, claimB] = await Promise.all([claimNextMediaOutboxForTest(), claimNextMediaOutboxForTest()])
      expect([claimA, claimB].filter(Boolean).length).toBe(1)
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: passConc.id }, data: { status: 'delivered', leaseUntil: null } })

      // D) P1-2: `skipped: true` with missing digest retries (`INCOMPLETE_READINESS_ACK`),
      //    whereas contradictory non-empty digest routes to `needs_manual` + `failed`!
      const uSkipDig = await prisma.user.create({
        data: { email: `r2-skipdig-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const passSkipDig = await prisma.mediaPass.create({
        data: {
          userId: uSkipDig.id,
          lifecycleState: 'active',
          provisioningState: 'provisioning',
          principalPreparedAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      const skipOutbox = await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `skip-dig-${Date.now()}`,
          passId: passSkipDig.id,
          policyVersion: 1,
          eventType: 'policy_sync',
          payload: {
            serviceNamespace: config.mediaPass.namespace,
            userId: uSkipDig.id,
            allowed: true,
            accountBanned: false,
            lifecycleState: 'active',
            expiresAt: passSkipDig.expiresAt!.toISOString(),
            graceUntil: null,
            baseQuotaBytes: BASE_QUOTA.toString(),
            effectiveQuotaBytes: BASE_QUOTA.toString(),
            purgeGeneration: 0,
          },
        },
      })
      applyMode = 'skipped_missing_digest'
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const afterMissDig = await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: skipOutbox.id } })
      expect(afterMissDig.status).toBe('pending')
      expect(afterMissDig.lastError).toBe('INCOMPLETE_READINESS_ACK')
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: passSkipDig.id } })).provisioningState).toBe('retrying')

      await prisma.mediaEntitlementOutbox.update({ where: { id: skipOutbox.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } })
      applyMode = 'skipped_wrong_digest'
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect((await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: skipOutbox.id } })).status).toBe('failed')
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: passSkipDig.id } })).provisioningState).toBe('needs_manual')
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })

      // E) P1-3: Delayed pre-rename policy_sync reply MUST NOT overwrite completed rename!
      const uRenRace = await prisma.user.create({
        data: { email: `r2-renrace-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const passRenRace = await prisma.mediaPass.create({
        data: {
          userId: uRenRace.id,
          lifecycleState: 'active',
          provisioningState: 'ready',
          embyUsername: 'old_before_rename',
          principalPreparedAt: new Date(),
          readyAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 2,
          lastGrantSequence: 1,
        },
      })
      liveNames.set(uRenRace.id, 'old_before_rename')
      await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `ren-race-${Date.now()}`,
          passId: passRenRace.id,
          policyVersion: 2,
          eventType: 'policy_sync',
          payload: {
            serviceNamespace: config.mediaPass.namespace,
            userId: uRenRace.id,
            allowed: true,
            accountBanned: false,
            lifecycleState: 'active',
            expiresAt: passRenRace.expiresAt!.toISOString(),
            graceUntil: null,
            baseQuotaBytes: BASE_QUOTA.toString(),
            effectiveQuotaBytes: BASE_QUOTA.toString(),
            purgeGeneration: 0,
          },
        },
      })
      renameRaceUserId = uRenRace.id
      applyMode = 'delay_rename_race'
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: passRenRace.id } })).embyUsername).toBe('brand_new_name')

      // E2) R3 P1-2: Same-generation rename completing while policy_sync was snapshotted with pendingRenameUsername
      //     MUST NEVER be overwritten by a delayed pre-rename reply!
      const uSameGen = await prisma.user.create({
        data: { email: `r3-samegen-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const passSameGen = await prisma.mediaPass.create({
        data: {
          userId: uSameGen.id,
          lifecycleState: 'active',
          provisioningState: 'ready',
          embyUsername: 'old_same_gen',
          pendingRenameUsername: 'completed_same_gen',
          pendingRenameStartedAt: new Date(),
          renameGeneration: 1,
          principalPreparedAt: new Date(),
          readyAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 2,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `same-gen-${Date.now()}`,
          passId: passSameGen.id,
          policyVersion: 2,
          eventType: 'policy_sync',
          payload: {
            serviceNamespace: config.mediaPass.namespace,
            userId: uSameGen.id,
            allowed: true,
            accountBanned: false,
            lifecycleState: 'active',
            expiresAt: passSameGen.expiresAt!.toISOString(),
            graceUntil: null,
            baseQuotaBytes: BASE_QUOTA.toString(),
            effectiveQuotaBytes: BASE_QUOTA.toString(),
            purgeGeneration: 0,
          },
        },
      })
      sameGenRenameUserId = uSameGen.id
      applyMode = 'same_gen_rename_race'
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: passSameGen.id } })).embyUsername).toBe('completed_same_gen')

      // F) P2-2: After early warning (`adminAlertedAt`), retry exhaustion STILL emits a distinct terminal manual alert!
      const uTerm = await prisma.user.create({
        data: { email: `r2-term-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const passTerm = await prisma.mediaPass.create({
        data: {
          userId: uTerm.id,
          lifecycleState: 'active',
          provisioningState: 'provisioning',
          principalPreparedAt: new Date(),
          provisioningStartedAt: new Date(Date.now() - 5 * 60_000),
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      const termOutbox = await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `term-alert-${Date.now()}`,
          passId: passTerm.id,
          policyVersion: 1,
          eventType: 'policy_sync',
          attempts: 2, // next claim = 3 -> triggers early warning
          payload: { userId: uTerm.id, allowed: true, accountBanned: false },
        },
      })
      applyMode = 'fail_500'
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const afterEarly = await prisma.mediaPass.findUniqueOrThrow({ where: { id: passTerm.id } })
      expect(afterEarly.adminAlertedAt).not.toBeNull()
      expect(afterEarly.terminalAlertedAt).toBeNull()
      const warnCount = await prisma.mediaEntitlementOutbox.count({
        where: { passId: passTerm.id, eventType: 'provision_failed' },
      })
      expect(warnCount).toBe(1)

      // Now exhaust attempts (19 -> 20) -> MUST emit a 2nd distinct terminal `needsManual: true` alert!
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: passTerm.id, eventType: 'provision_failed' }, data: { status: 'delivered' } })
      await prisma.mediaEntitlementOutbox.update({
        where: { id: termOutbox.id },
        data: { attempts: 19, nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      applyMode = 'ok'
      const afterTerminal = await prisma.mediaPass.findUniqueOrThrow({ where: { id: passTerm.id } })
      expect(afterTerminal.provisioningState).toBe('needs_manual')
      expect(afterTerminal.terminalAlertedAt).not.toBeNull()
      const termAlerts = await prisma.mediaEntitlementOutbox.findMany({
        where: { passId: passTerm.id, eventType: 'provision_failed' },
        orderBy: { id: 'asc' },
      })
      expect(termAlerts.length).toBe(2)
      expect((termAlerts[0].payload as Record<string, unknown>).needsManual).toBe(false)
      expect((termAlerts[1].payload as Record<string, unknown>).needsManual).toBe(true)
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })

      // G) P2-3: Cross-column username reservation concurrency race:
      //    User A onboarding (`embyUsername = 'shared_hero'`) vs User B renaming (`pendingRenameUsername = 'shared_hero'`)
      //    running concurrently across two PG connections -> STRICTLY ONE succeeds, the other gets 409 conflict!
      const uRaceOnboard = await prisma.user.create({
        data: { email: `r2-onb-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const uRaceRename = await prisma.user.create({
        data: { email: `r2-ren-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await prisma.mediaPass.create({
        data: {
          userId: uRaceOnboard.id,
          lifecycleState: 'active',
          provisioningState: 'awaiting_username',
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaPass.create({
        data: {
          userId: uRaceRename.id,
          lifecycleState: 'active',
          provisioningState: 'ready',
          embyUsername: 'old_b_name',
          principalPreparedAt: new Date(),
          readyAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      liveNames.set(uRaceRename.id, 'old_b_name')
      const raceSettled = await Promise.allSettled([
        setOrRenameEmbyUsername({ userId: uRaceOnboard.id, mode: 'custom', username: 'shared_hero' }),
        setOrRenameEmbyUsername({ userId: uRaceRename.id, mode: 'custom', username: 'shared_hero' }),
      ])
      expect(raceSettled.filter(r => r.status === 'fulfilled').length).toBe(1)
      expect(raceSettled.filter(r => r.status === 'rejected').length).toBe(1)

      // H) P1-4 + P1-5 + P1-6:
      //    1) Paid checkout before delivery serializes against welcome-gift eligibility (`paid_order_in_progress`),
      //    2) Paid `needs_manual` (`needs_reconcile`) job is recovered via `reconcileMediaPasses` -> delivered!
      //    3) Expired `awaiting_username` welcome pass can recover via paid base-pass checkout while preserving MediaTgBindGiftClaim!
      const mediaProduct = await createTestProduct('云端影院通行证 R2', 200, 100, ['slot-r2'])
      await prisma.product.update({
        where: { id: mediaProduct.id },
        data: { deliveryMode: 'manual_service' },
      })
      const baseOffer = await prisma.offer.create({
        data: {
          productId: mediaProduct.id,
          name: '30天通行证',
          price: 200,
          stock: 100,
          status: 'active',
          deliveryMode: 'manual_service',
          externalIntegration: MEDIA_PASS_PROVIDER_ID,
          externalSku: 'media_pass_30d',
          validityDays: 30,
        },
      })

      const uPaid = await prisma.user.create({
        data: {
          email: `r2-paid-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          emailVerified: new Date(),
          pointAccount: { create: { balance: 1000, frozenBalance: 0, generalBalance: 1000, checkinBalance: 0 } },
        },
      })
      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000050', userId: uPaid.id } })
      // Give uPaid an active faka_bridge order so gift eligibility WOULD fire if not serialized by paid checkout!
      const subOrderPaid = await prisma.order.create({
        data: {
          userId: uPaid.id,
          productId: mediaProduct.id,
          price: 100,
          status: 'closed',
          externalFulfillmentProvider: 'faka_bridge',
        },
      })
      await prisma.deliveryRecord.create({
        data: { orderId: subOrderPaid.id, userId: uPaid.id, productId: mediaProduct.id, content: 'ok', expiresAt: new Date(Date.now() + 20 * DAY_MS) },
      })

      paidManualFixed = false
      const paidOrderRes = await createOrder(uPaid.id, mediaProduct.id, {
        offerId: baseOffer.id,
        idempotencyKey: randomUUID(),
      })
      const paidJob = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { orderId: paidOrderRes.orderId } })

      // Gift eligibility check MUST defer (`PAID_ORDER_IN_PROGRESS` cooldown, NOT grant awaiting_username!)
      await prisma.mediaGiftEligibilityCheck.upsert({
        where: { userId: uPaid.id },
        create: { userId: uPaid.id, status: 'pending', trigger: 'tg_bind', nextAttemptAt: new Date(Date.now() - 1000) },
        update: { status: 'pending', nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect(await prisma.mediaPass.findUnique({ where: { userId: uPaid.id } })).toBeNull()
      const deferredCheck = await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uPaid.id } })
      expect(deferredCheck.status).toBe('cooldown')
      expect(deferredCheck.lastError).toBe('PAID_ORDER_IN_PROGRESS')

      // P1-6: Paid FulfillmentJob hits permanent `needs_manual` -> `needs_reconcile` ->
      // `reconcileMediaPasses` recovers it via `/internal/fulfillment/recover` + immediate query -> order delivers!
      expect(await processFulfillmentJob(paidJob.id)).toBe('reconcile')
      expect((await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: paidJob.id } })).status).toBe('needs_reconcile')
      const recPaid = await reconcileMediaPasses({ userId: uPaid.id, redriveFailedOutbox: true, syncRemoteVersions: false })
      expect(recPaid.recoveredPaidJobs).toBe(1)
      expect((await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: paidJob.id } })).status).toBe('succeeded')
      expect((await prisma.order.findUniqueOrThrow({ where: { id: paidOrderRes.orderId } })).status).toBe('delivered')
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uPaid.id } })).embyUsername).toBe('paid_recovered_user')

      // P1-5: Expired `awaiting_username` welcome pass recovers cleanly via paid base-pass checkout!
      const uExpWelcome = await prisma.user.create({
        data: {
          email: `r2-expw-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          emailVerified: new Date(),
          pointAccount: { create: { balance: 1000, frozenBalance: 0, generalBalance: 1000, checkinBalance: 0 } },
        },
      })
      const expPass = await prisma.mediaPass.create({
        data: {
          userId: uExpWelcome.id,
          lifecycleState: 'grace_expired',
          provisioningState: 'awaiting_username',
          expiresAt: new Date(Date.now() - 2 * DAY_MS),
          graceUntil: new Date(Date.now() + 12 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      const expGrant = await prisma.mediaEntitlementGrant.create({
        data: {
          passId: expPass.id,
          operationKey: `tg_bind_gift:u${uExpWelcome.id}`,
          kind: 'pass_days',
          skuSnapshot: 'media_pass_30d',
          durationDays: 30,
          quotaBytes: 0n,
          effectiveAt: new Date(Date.now() - 32 * DAY_MS),
          startsAt: new Date(Date.now() - 32 * DAY_MS),
          endsAt: new Date(Date.now() - 2 * DAY_MS),
          grantSequence: 1,
          status: 'active',
          source: 'tg_bind_gift',
        },
      })
      await prisma.mediaTgBindGiftClaim.create({
        data: {
          userId: uExpWelcome.id,
          telegramId: '92000051',
          passId: expPass.id,
          grantId: expGrant.id,
          operationKey: `tg_bind_gift:u${uExpWelcome.id}`,
          qualifyingSource: 'local_order',
        },
      })

      paidManualFixed = true
      const recoverOrder = await createOrder(uExpWelcome.id, mediaProduct.id, {
        offerId: baseOffer.id,
        idempotencyKey: randomUUID(),
      })
      const recoverJob = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { orderId: recoverOrder.orderId } })
      expect(await processFulfillmentJob(recoverJob.id)).toBe('delivered')
      const recoveredPassBeforeSync = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uExpWelcome.id } })
      expect(recoveredPassBeforeSync.provisioningState).toBe('provisioning')
      expect(recoveredPassBeforeSync.principalPreparedAt).not.toBeNull()
      // Strict readiness sync completes -> `ready` while preserving original MediaTgBindGiftClaim!
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: { not: expPass.id }, status: 'pending' }, data: { status: 'delivered' } })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      const recoveredPassReady = await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uExpWelcome.id } })
      expect(recoveredPassReady.provisioningState).toBe('ready')
      expect(recoveredPassReady.expiresAt!.getTime()).toBeGreaterThan(Date.now())
      expect(await prisma.mediaTgBindGiftClaim.findUnique({ where: { userId: uExpWelcome.id } })).not.toBeNull()

      // I) R3 P1-5: Automatic failed_without_effect refund re-opens deferred `PAID_ORDER_IN_PROGRESS` eligibility
      //    AND due `PAID_ORDER_IN_PROGRESS` cooldown rows are directly claimable by the eligibility worker!
      const uAutoRef = await prisma.user.create({
        data: {
          email: `r3-autoref-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          emailVerified: new Date(),
          pointAccount: { create: { balance: 1000, frozenBalance: 0, generalBalance: 1000, checkinBalance: 0 } },
        },
      })
      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000052', userId: uAutoRef.id } })
      const subOrderRef = await prisma.order.create({
        data: { userId: uAutoRef.id, productId: mediaProduct.id, price: 100, status: 'closed', externalFulfillmentProvider: 'faka_bridge' },
      })
      await prisma.deliveryRecord.create({
        data: { orderId: subOrderRef.id, userId: uAutoRef.id, productId: mediaProduct.id, content: 'ok', expiresAt: new Date(Date.now() + 20 * DAY_MS) },
      })
      const failPaidOrd = await createOrder(uAutoRef.id, mediaProduct.id, { offerId: baseOffer.id, idempotencyKey: randomUUID() })
      const failPaidJob = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { orderId: failPaidOrd.orderId } })
      await prisma.mediaGiftEligibilityCheck.create({
        data: { userId: uAutoRef.id, status: 'pending', trigger: 'tg_bind', nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect((await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uAutoRef.id } })).lastError).toBe('PAID_ORDER_IN_PROGRESS')

      // Automatic failed_without_effect refund invokes onUndeliveredRefundInTx -> reopens eligibility immediately!
      failPaidWithoutEffectUserId = uAutoRef.id
      expect(await processFulfillmentJob(failPaidJob.id)).toBe('refunded')
      failPaidWithoutEffectUserId = -1
      const reopenedCheck = await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uAutoRef.id } })
      expect(reopenedCheck.status).toBe('pending')
      // Even if forced back to a due PAID_ORDER_IN_PROGRESS cooldown, claimNextEligibilityCheck STILL claims it!
      await prisma.mediaGiftEligibilityCheck.update({
        where: { userId: uAutoRef.id },
        data: { status: 'cooldown', lastError: 'PAID_ORDER_IN_PROGRESS', nextAttemptAt: new Date(Date.now() - 1000) },
      })
      expect(await runMediaGiftEligibilityCheckOnce()).toBe(true)
      expect((await prisma.mediaGiftEligibilityCheck.findUniqueOrThrow({ where: { userId: uAutoRef.id } })).status).toBe('granted')
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { userId: uAutoRef.id } })).provisioningState).toBe('awaiting_username')

      // J) R3 P1-6: Expired pass whose principal was durably prepared (`provisioning`, 0 pending outbox)
      //    can recover cleanly via paid base-pass checkout and reach `ready`!
      const uExpPrep = await prisma.user.create({
        data: {
          email: `r3-expprep-${Date.now()}@example.com`,
          password: 'hash',
          status: 'active',
          emailVerified: new Date(),
          pointAccount: { create: { balance: 1000, frozenBalance: 0, generalBalance: 1000, checkinBalance: 0 } },
        },
      })
      const expPrepPass = await prisma.mediaPass.create({
        data: {
          userId: uExpPrep.id,
          lifecycleState: 'grace_expired',
          provisioningState: 'provisioning',
          principalPreparedAt: new Date(Date.now() - 5 * DAY_MS),
          embyUsername: 'prepared_then_expired',
          expiresAt: new Date(Date.now() - 1 * DAY_MS),
          policyVersion: 2,
          lastGrantSequence: 1,
        },
      })
      const recPrepOrd = await createOrder(uExpPrep.id, mediaProduct.id, { offerId: baseOffer.id, idempotencyKey: randomUUID() })
      const recPrepJob = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { orderId: recPrepOrd.orderId } })
      expect(await processFulfillmentJob(recPrepJob.id)).toBe('delivered')
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: { not: expPrepPass.id }, status: 'pending' }, data: { status: 'delivered' } })
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: expPrepPass.id } })).provisioningState).toBe('ready')

      // K) R3 P1-7: Reconciliation repairs a stranded `provisioning` pass whose remote status is
      //    `provisioned: false` AND omits `desiredEmbyUsername` for canonical `mn_<uid>` names!
      const uStranded = await prisma.user.create({
        data: { email: `r3-stranded-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const strandedPass = await prisma.mediaPass.create({
        data: {
          userId: uStranded.id,
          lifecycleState: 'active',
          provisioningState: 'provisioning',
          embyUsername: `mn_${uStranded.id}`,
          expiresAt: new Date(Date.now() + 20 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementGrant.create({
        data: {
          passId: strandedPass.id,
          operationKey: `stranded-g-${uStranded.id}`,
          kind: 'pass_days',
          skuSnapshot: 'media_pass_30d',
          durationDays: 30,
          quotaBytes: 0n,
          effectiveAt: new Date(),
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 20 * DAY_MS),
          grantSequence: 1,
          status: 'active',
          source: 'order',
        },
      })
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })
      await reconcileMediaPasses({ userId: uStranded.id, redriveFailedOutbox: false, syncRemoteVersions: true })
      const repairedOutbox = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
        where: { passId: strandedPass.id, eventType: 'provision_and_sync', status: 'pending' },
      })
      expect((repairedOutbox.payload as Record<string, unknown>).desiredEmbyUsername).toBeUndefined()

      // L) R4 P1-4: Active `retrying` pass with STALE `principalPreparedAt != null` AND a pending
      //    `provision_and_sync` event while core explicitly reports `provisioned: false` ->
      //    reconcile MUST invalidate `principalPreparedAt`, supersede old event, enqueue fresh gen+opKey,
      //    and outbox execution MUST call `/internal/fulfillment/execute` and reach `ready`!
      const uStalePrep = await prisma.user.create({
        data: { email: `r4-staleprep-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const stalePrepPass = await prisma.mediaPass.create({
        data: {
          userId: uStalePrep.id,
          lifecycleState: 'active',
          provisioningState: 'retrying',
          provisioningGeneration: 1,
          principalPreparedAt: new Date(Date.now() - 60_000),
          embyUsername: 'recovered_custom',
          expiresAt: new Date(Date.now() + 20 * DAY_MS),
          policyVersion: 2,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementGrant.create({
        data: {
          passId: stalePrepPass.id,
          operationKey: `stale-prep-g-${uStalePrep.id}`,
          kind: 'pass_days',
          skuSnapshot: 'media_pass_30d',
          durationDays: 30,
          quotaBytes: 0n,
          effectiveAt: new Date(),
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 20 * DAY_MS),
          grantSequence: 1,
          status: 'active',
          source: 'tg_bind_gift',
        },
      })
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })
      const oldStaleProv = await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `stale-prep-prov-${Date.now()}`,
          passId: stalePrepPass.id,
          policyVersion: 2,
          eventType: 'provision_and_sync',
          payload: {
            serviceNamespace: config.mediaPass.namespace,
            userId: uStalePrep.id,
            operationKey: `tg_bind_gift:u${uStalePrep.id}:g1`,
            sku: 'media_pass_30d',
            desiredEmbyUsername: 'recovered_custom',
            provisioningGeneration: 1,
            allowed: true,
            accountBanned: false,
          },
        },
      })
      await prisma.chatBinding.create({ data: { platform: 'telegram', platformId: '92000088', userId: uStalePrep.id } })
      // Seed historical g1 ready notification to verify R5 P2-2 generation-scoped ready dedup (`media-ready:<id>:g2`)!
      await prisma.mediaEntitlementOutbox.create({
        data: {
          eventId: `media-ready:${stalePrepPass.id}:g1`,
          passId: stalePrepPass.id,
          policyVersion: 1,
          eventType: 'provision_ready',
          status: 'delivered',
          payload: { userId: uStalePrep.id },
        },
      })
      await reconcileMediaPasses({ userId: uStalePrep.id, redriveFailedOutbox: false, syncRemoteVersions: true })
      const refreshedStalePass = await prisma.mediaPass.findUniqueOrThrow({ where: { id: stalePrepPass.id } })
      expect(refreshedStalePass.principalPreparedAt).toBeNull()
      expect(refreshedStalePass.provisioningGeneration).toBe(2)
      expect((await prisma.mediaEntitlementOutbox.findUniqueOrThrow({ where: { id: oldStaleProv.id } })).status).toBe('delivered')
      stubCore.calls.length = 0
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      expect(stubCore.calls.map(c => c.path)).toEqual(['/internal/fulfillment/execute', '/internal/policy/apply'])
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: stalePrepPass.id } })).provisioningState).toBe('ready')
      // R5 P2-2: Fresh `media-ready:<id>:g2` ready notification MUST be enqueued for the replacement principal!
      const freshReadyNotif = await prisma.mediaEntitlementOutbox.findUnique({
        where: { eventId: `media-ready:${stalePrepPass.id}:g2` },
      })
      expect(freshReadyNotif).not.toBeNull()

      // L2) R5 P1-3: Reconcile repair hitting `USERNAME_TAKEN` MUST escalate to `needs_manual`
      //     (`RECONCILE_USERNAME_COLLISION`), NEVER revert to `awaiting_username`!
      const uRecColl = await prisma.user.create({
        data: { email: `r5-reccoll-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      const recCollPass = await prisma.mediaPass.create({
        data: {
          userId: uRecColl.id,
          lifecycleState: 'active',
          provisioningState: 'ready',
          provisioningGeneration: 1,
          principalPreparedAt: new Date(Date.now() - 60_000),
          readyAt: new Date(Date.now() - 60_000),
          embyUsername: 'orphan_emby_user',
          expiresAt: new Date(Date.now() + 20 * DAY_MS),
          policyVersion: 2,
          lastGrantSequence: 1,
        },
      })
      await prisma.mediaEntitlementGrant.create({
        data: {
          passId: recCollPass.id,
          operationKey: `rec-coll-g-${uRecColl.id}`,
          kind: 'pass_days',
          skuSnapshot: 'media_pass_30d',
          durationDays: 30,
          quotaBytes: 0n,
          effectiveAt: new Date(),
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 20 * DAY_MS),
          grantSequence: 1,
          status: 'active',
          source: 'tg_bind_gift',
        },
      })
      await prisma.mediaEntitlementOutbox.updateMany({ where: { status: 'pending' }, data: { status: 'delivered' } })
      await reconcileMediaPasses({ userId: uRecColl.id, redriveFailedOutbox: false, syncRemoteVersions: true })
      reconcileCollisionUserId = uRecColl.id
      expect(await runMediaEntitlementOutboxOnce()).toBe(true)
      reconcileCollisionUserId = -1
      const recCollAfter = await prisma.mediaPass.findUniqueOrThrow({ where: { id: recCollPass.id } })
      expect(recCollAfter.provisioningState).toBe('needs_manual')
      expect(recCollAfter.provisioningErrorCode).toBe('RECONCILE_USERNAME_COLLISION')

      // After operator resolves the conflict in Emby, concurrent redrives MUST serialize under
      // canonical locks so `provisioningGeneration` increments exactly ONCE and the outbox
      // receives a matching fresh operationKey -> drains cleanly to `ready`!
      const prevGen = recCollAfter.provisioningGeneration
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: recCollPass.id, eventType: 'provision_failed' }, data: { status: 'delivered' } })
      const [recRedriveA, recRedriveB] = await Promise.all([
        reconcileMediaPasses({ userId: uRecColl.id, redriveFailedOutbox: true, syncRemoteVersions: false }),
        reconcileMediaPasses({ userId: uRecColl.id, redriveFailedOutbox: true, syncRemoteVersions: false }),
      ])
      expect(recRedriveA.redrivenOutbox + recRedriveB.redrivenOutbox).toBe(1)
      const redrivenCollPass = await prisma.mediaPass.findUniqueOrThrow({ where: { id: recCollPass.id } })
      expect(redrivenCollPass.provisioningGeneration).toBe(prevGen + 1)
      expect(redrivenCollPass.provisioningState).toBe('retrying')
      const redrivenProvRow = await prisma.mediaEntitlementOutbox.findFirstOrThrow({
        where: { passId: recCollPass.id, eventType: 'provision_and_sync', status: 'pending' },
      })
      expect((redrivenProvRow.payload as Record<string, unknown>).operationKey).toBe(
        `reconcile_provision:u${uRecColl.id}:g${prevGen + 1}`,
      )
      expect((redrivenProvRow.payload as Record<string, unknown>).provisioningGeneration).toBe(prevGen + 1)
      await prisma.mediaEntitlementOutbox.updateMany({ where: { passId: { not: recCollPass.id }, status: 'pending' }, data: { status: 'delivered' } })
      while (await runMediaEntitlementOutboxOnce()) { /* drain redriven provision + reconcile policy_sync */ }
      expect((await prisma.mediaPass.findUniqueOrThrow({ where: { id: recCollPass.id } })).provisioningState).toBe('ready')

      // M) R4 P2-2: Unresolved leased paid job is accurately counted in `remainingPaidJobs` (NOT 0)!
      const leasedPaidOrder = await prisma.order.create({
        data: { userId: uStalePrep.id, productId: mediaProduct.id, offerId: baseOffer.id, price: 200, status: 'pending', externalFulfillmentProvider: MEDIA_PASS_PROVIDER_ID },
      })
      await prisma.fulfillmentJob.create({
        data: {
          orderId: leasedPaidOrder.id,
          providerId: MEDIA_PASS_PROVIDER_ID,
          operationKey: `MN-media_pass-${leasedPaidOrder.id}`,
          skuSnapshot: 'media_pass_30d',
          status: 'needs_reconcile',
          leaseToken: 'active-lease',
          leaseUntil: new Date(Date.now() + 60_000),
        },
      })
      const leasedRec = await reconcileMediaPasses({ userId: uStalePrep.id, redriveFailedOutbox: false, syncRemoteVersions: false })
      expect(leasedRec.recoveredPaidJobs).toBe(0)
      expect(leasedRec.remainingPaidJobs).toBe(1)

      // N) R4 P2-3: /bind/confirm on an expired `awaiting_username` pass returns `awaitingUsername: false`!
      const uExpBind = await prisma.user.create({
        data: { email: `r4-expbind-${Date.now()}@example.com`, password: 'hash', status: 'active', emailVerified: new Date() },
      })
      await prisma.mediaPass.create({
        data: {
          userId: uExpBind.id,
          lifecycleState: 'grace_expired',
          provisioningState: 'awaiting_username',
          expiresAt: new Date(Date.now() - 2 * DAY_MS),
          policyVersion: 1,
          lastGrantSequence: 1,
        },
      })
      await prisma.chatBindCode.create({
        data: {
          codeHash: createHash('sha256').update('778899', 'utf8').digest('hex'),
          platform: 'telegram',
          platformId: '92000099',
          userId: uExpBind.id,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      })
      const expBindRes = await sendBotV2('/api/bot/v2/media/bind/confirm', {
        platform: 'telegram',
        platformId: '92000099',
        code: '778899',
      })
      expect(expBindRes.status).toBe(200)
      expect(expBindRes.body.awaitingUsername).toBe(false)
    } finally {
      await stubCore.close()
    }
  })
})
