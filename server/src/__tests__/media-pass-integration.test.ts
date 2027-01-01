import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHmac, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { __resetRedisForTests, __setRedisForTests, type RedisLike } from '../lib/redis.js'
import { api, createTestMerchant, createTestProduct } from './helpers.js'
import { deliverExternalResultInTx } from '../modules/fulfillment/apply.js'
import { resolveOrder } from '../modules/admin/orderAdmin.js'
import { reviewOrderFulfillment } from '../modules/admin/fulfillmentReview.js'
import { createBan } from '../modules/accountGovernance/service.js'
import {
  computeEntitlementsFromGrants,
  computeMediaPolicyDigest,
  grantLegacyPassInTx,
  grantMediaEntitlementInTx,
} from '../modules/mediaEntitlements/ledger.js'
import { runMediaLifecycleSweep } from '../modules/mediaEntitlements/lifecycleCron.js'
import { runMediaEntitlementOutboxOnce } from '../modules/mediaEntitlements/outboxWorker.js'
import { DAY_MS, GIB_BYTES, MEDIA_PASS_PROVIDER_ID, resolveMediaSku } from '../modules/mediaEntitlements/skuPolicy.js'
import { prepareSignedJsonV2, signProtocolV2, verifyProtocolV2 } from '../lib/signedProtocolV2.js'
import { renderChatBindOtp } from '../lib/mailer/templates/kinds/chatBindOtp.js'
import { buildBotSignPayload } from '../modules/chatbot/service.js'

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
  async get() { return null }
  async set(key: string) { if (this.values.has(key)) return null; this.values.add(key); return 'OK' }
  async del() { return 0 }
  async incr() { return 1 }
  async eval() { return null }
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

async function startStubMediaCore(handler: (path: string, body: Record<string, unknown>) => { status: number; body: Record<string, unknown> }) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      calls.push({ path: req.url ?? '', body: parsed })
      const out = handler(req.url ?? '', parsed)
      const raw = JSON.stringify(out.body)
      res.writeHead(out.status, { 'content-type': 'application/json' })
      res.end(raw)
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

  beforeEach(() => {
    __setRedisForTests(new InMemoryAtomicRedis())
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
})
