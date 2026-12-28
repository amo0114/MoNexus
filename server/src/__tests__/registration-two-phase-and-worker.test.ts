import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { createAbuseLimiter } from '../lib/abuseLimiter.js'
import { logger } from '../lib/logger.js'
import { CaptureMailer } from '../lib/mailer/capture.js'
import { __setMailerForTesting, type Mailer, type MailMessage } from '../lib/mailer/index.js'
import { SMTP_TOTAL_DEADLINE_MS } from '../lib/mailer/types.js'
import { prisma } from '../lib/prisma.js'
import { __resetRedisForTests, __setRedisForTests, getRedis, quitRedis, type RedisLike } from '../lib/redis.js'
import {
  claimNextRegistrationMailJob,
  drainRegistrationMailWorker,
  processRegistrationMailJob,
  REGISTRATION_MAIL_LEASE_MS,
  REGISTRATION_MAIL_MAX_ATTEMPTS,
} from '../modules/auth/registrationMailWorker.js'
import { evaluateRegistrationMailReady } from '../modules/auth/registrationLock.js'
import { completeRegistration } from '../modules/auth/service.js'
import {
  api,
  createTestUser,
  extractRegistrationTokenFromMail,
  issueRegistrationTokenViaApi,
  issueTestInviteCode,
} from './helpers.js'

class InMemoryRedis implements RedisLike {
  status = 'ready'
  readonly counts = new Map<string, number>()

  async get() { return null }
  async set() { return 'OK' }
  async del() { return 0 }
  async incr() { return 1 }
  async ping() { return 'PONG' }

  async eval(_script: string, _numKeys: number, key: string, rawTtl: string) {
    const next = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, next)
    return [next, Number(rawTtl)]
  }
}

describe('two-phase email-proof registration, async mail worker, and concurrency invariants', () => {
  const originalAbuseHashKey = config.abuseHashKey
  const originalAbuseMode = config.abuseProtectionMode
  const originalRedisEnabled = config.redisEnabled
  const originalRedisRequired = config.redisRequired

  beforeEach(async () => {
    await prisma.systemConfig.deleteMany()
    await prisma.mailRuntimeConfig.deleteMany()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    __setMailerForTesting(null)
    __resetRedisForTests()
    config.abuseHashKey = originalAbuseHashKey
    config.abuseProtectionMode = originalAbuseMode
    config.redisEnabled = originalRedisEnabled
    config.redisRequired = originalRedisRequired
    await prisma.systemConfig.deleteMany()
    await prisma.mailRuntimeConfig.deleteMany()
  })

  it('enforces lease > SMTP_TOTAL_DEADLINE_MS and production console-mailer fail-closed', () => {
    expect(REGISTRATION_MAIL_LEASE_MS).toBeGreaterThan(SMTP_TOTAL_DEADLINE_MS)
    expect(
      evaluateRegistrationMailReady(
        { mailer: { kind: 'console' }, source: 'environment', version: 0 },
        'production',
      ),
    ).toBe(false)
    expect(
      evaluateRegistrationMailReady(
        { mailer: { kind: 'console' }, source: 'environment', version: 0 },
        'test',
      ),
    ).toBe(true)
  })

  it('keeps register/start indistinguishable for new, existing active, and banned emails (zero enumeration)', async () => {
    await createTestUser('active-existing@test.local')
    const { user: bannedUser } = await createTestUser('banned-existing@test.local')
    await prisma.user.update({ where: { id: bannedUser.id }, data: { status: '已封禁' } })
    // Even without ABUSE_HASH_KEY (local dev), existing-account branch must never throw.
    config.abuseHashKey = undefined

    const mailer = new CaptureMailer()
    __setMailerForTesting(mailer)

    const [freshRes, existingRes, bannedRes] = await Promise.all([
      api.post('/api/auth/register/start').send({ email: 'brand-new@test.local' }).expect(202),
      api.post('/api/auth/register/start').send({ email: 'active-existing@test.local' }).expect(202),
      api.post('/api/auth/register/start').send({ email: 'banned-existing@test.local' }).expect(202),
    ])

    expect(freshRes.body).toEqual(existingRes.body)
    expect(freshRes.body).toEqual(bannedRes.body)

    const processed = await drainRegistrationMailWorker()
    expect(processed).toBe(3)

    // New email receives confirmation link; existing active receives safety notice without token;
    // banned account is suppressed silently with zero email sent.
    const freshMail = mailer.lastTo('brand-new@test.local')
    const existingMail = mailer.lastTo('active-existing@test.local')
    const bannedMail = mailer.lastTo('banned-existing@test.local')

    expect(freshMail?.text).toContain('/register/complete#token=')
    expect(existingMail?.subject).toContain('账号安全提醒')
    expect(existingMail?.text).not.toContain('#token=')
    expect(bannedMail).toBeUndefined()

    const bannedRow = await prisma.pendingRegistration.findFirstOrThrow({
      where: { email: 'banned-existing@test.local' },
    })
    expect(bannedRow.deliveryStatus).toBe('suppressed')
    expect(bannedRow.lastDeliveryError).toBe('ACCOUNT_BANNED')
    expect(bannedRow.active).toBe(false)
  })

  it('fails closed on broken encrypted MailRuntimeConfig without leaking diagnostics and keeps forgot-password challenge independent', async () => {
    await prisma.mailRuntimeConfig.create({
      data: {
        id: 1,
        active: {
          host: 'smtp.broken.test',
          port: 587,
          secure: false,
          from: 'noreply@broken.test',
          fromName: 'MoNexus',
        },
        activeCredentialsCiphertext: 'v1:bad-ciphertext-that-cannot-decrypt',
        activeVersion: 1,
      },
    })

    const status = await api.get('/api/auth/registration-status').expect(200)
    expect(status.body.registrationEnabled).toBe(true)
    expect(status.body.registrationAvailable).toBe(false)
    expect(JSON.stringify(status.body)).not.toContain('加密密钥')

    const start = await api
      .post('/api/auth/register/start')
      .send({ email: 'broken-mail@test.local' })
      .expect(503)
    expect(start.body.error.code).toBe('MAILER_NOT_CONFIGURED')
    expect(start.body.error.message).not.toContain('加密密钥')

    const forgotVerification = await api.get('/api/auth/forgot-password-verification').expect(200)
    expect(forgotVerification.headers['cache-control']).toBe('no-store')
    expect(forgotVerification.body).toHaveProperty('challenge')
  })

  it('redacts provider SMTP errors, retries with backoff, and transitions crashed final-attempt leases to failed', async () => {
    const warnSpy = vi.spyOn(logger, 'warn')
    const secretCanary = 'provider-secret-echo-canary'
    const failingMailer: Mailer = {
      async send(msg: MailMessage) {
        const err = new Error(`SMTP rejected ${msg.to} body=${msg.text} ${secretCanary}`) as Error & { code: string }
        err.code = 'ETIMEDOUT'
        throw err
      },
    }
    __setMailerForTesting(failingMailer)

    await api.post('/api/auth/register/start').send({ email: 'retry-worker@test.local' }).expect(202)
    await drainRegistrationMailWorker(1)

    const afterAttempt1 = await prisma.pendingRegistration.findFirstOrThrow({
      where: { email: 'retry-worker@test.local' },
    })
    expect(afterAttempt1.deliveryStatus).toBe('pending')
    expect(afterAttempt1.deliveryAttempts).toBe(1)
    expect(afterAttempt1.lastDeliveryError).toBe('ETIMEDOUT')
    expect(afterAttempt1.tokenHash).toBeNull()
    expect(afterAttempt1.active).toBe(false)
    expect(afterAttempt1.nextAttemptAt.getTime()).toBeGreaterThan(Date.now())

    // Raw provider error message & token must never appear in logger warnings.
    const loggedJson = JSON.stringify(warnSpy.mock.calls)
    expect(loggedJson).not.toContain(secretCanary)
    expect(loggedJson).not.toContain('retry-worker@test.local')
    expect(loggedJson).not.toContain('#token=')

    // Simulate a crash while holding the final attempt lease -> next claim sweeps it to failed.
    await prisma.pendingRegistration.update({
      where: { id: afterAttempt1.id },
      data: {
        deliveryStatus: 'leased',
        deliveryAttempts: REGISTRATION_MAIL_MAX_ATTEMPTS,
        leaseToken: 'crashed-worker-lease',
        leaseUntil: new Date(Date.now() - 1_000),
      },
    })
    const nextClaim = await claimNextRegistrationMailJob()
    expect(nextClaim).toBeNull()
    const failedRow = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: afterAttempt1.id } })
    expect(failedRow.deliveryStatus).toBe('failed')
    expect(failedRow.lastDeliveryError).toBe('LEASE_EXPIRED')
    expect(failedRow.leaseToken).toBeNull()
  })

  it('prevents an older delayed delivery from invalidating a newer active link (monotonic newest-wins)', async () => {
    const mailer = new CaptureMailer()
    __setMailerForTesting(mailer)

    await api.post('/api/auth/register/start').send({ email: 'out-of-order@test.local' }).expect(202)
    await api.post('/api/auth/register/start').send({ email: 'out-of-order@test.local' }).expect(202)

    // Claim both jobs in order; finish job #2 BEFORE job #1.
    const job1 = await claimNextRegistrationMailJob()
    const job2 = await claimNextRegistrationMailJob()
    expect(job1).not.toBeNull()
    expect(job2).not.toBeNull()
    expect(job2!.id).toBeGreaterThan(job1!.id)

    await processRegistrationMailJob(job2!)
    const newestMail = mailer.sent[mailer.sent.length - 1]!
    const newestToken = extractRegistrationTokenFromMail(newestMail)

    // Now delayed job #1 finishes after job #2 is already active.
    await processRegistrationMailJob(job1!)

    const row1 = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: job1!.id } })
    const row2 = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: job2!.id } })
    expect(row1.deliveryStatus).toBe('suppressed')
    expect(row1.active).toBe(false)
    expect(row2.deliveryStatus).toBe('delivered')
    expect(row2.active).toBe(true)

    // The newer link still completes registration cleanly.
    await api
      .post('/api/auth/register/complete')
      .send({ token: newestToken, password: 'New#Order-2026' })
      .expect(201)
  })

  it('allows only one winner under concurrent double completeRegistration on the same token', async () => {
    const { token } = await issueRegistrationTokenViaApi({ email: 'double-complete@test.local' })

    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const attempts = [
      (async () => { await barrier; return completeRegistration({ token, password: 'Conc#Pass-2026-A' }) })(),
      (async () => { await barrier; return completeRegistration({ token, password: 'Conc#Pass-2026-B' }) })(),
    ]
    release()

    const settled = await Promise.allSettled(attempts)
    expect(settled.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(settled.filter(r => r.status === 'rejected')).toHaveLength(1)
    expect(await prisma.user.count({ where: { email: 'double-complete@test.local' } })).toBe(1)
  })

  it('rolls back completely when two registrations race for the same one-time invite code, preserving the losing token', async () => {
    const { user: inviter } = await createTestUser('shared-code-inviter@test.local', 'Inv#Pass-2026', 'user', 0)
    await prisma.user.update({
      where: { id: inviter.id },
      data: { emailVerified: new Date(), createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1_000) },
    })
    const invite = await issueTestInviteCode(inviter.id)

    const p1 = await issueRegistrationTokenViaApi({ email: 'code-race-1@test.local', inviteCode: invite.code })
    const p2 = await issueRegistrationTokenViaApi({ email: 'code-race-2@test.local', inviteCode: invite.code })

    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const attempts = [
      (async () => { await barrier; return completeRegistration({ token: p1.token, password: 'Race#Code-2026-1' }) })(),
      (async () => { await barrier; return completeRegistration({ token: p2.token, password: 'Race#Code-2026-2' }) })(),
    ]
    release()
    const settled = await Promise.allSettled(attempts)

    expect(settled.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(settled.filter(r => r.status === 'rejected')).toHaveLength(1)

    const loserToken = settled[0].status === 'rejected' ? p1.token : p2.token
    const loserEmail = settled[0].status === 'rejected' ? 'code-race-1@test.local' : 'code-race-2@test.local'
    expect(await prisma.user.findUnique({ where: { email: loserEmail } })).toBeNull()

    // Losing user's PendingRegistration was rolled back, so they can clear the invite code (`null`) and complete!
    await api
      .post('/api/auth/register/complete')
      .send({ token: loserToken, password: 'Race#Code-2026-Retry', inviteCode: null })
      .expect(201)
    const loserUser = await prisma.user.findUniqueOrThrow({ where: { email: loserEmail } })
    expect(await prisma.inviteRelation.count({ where: { inviteeId: loserUser.id } })).toBe(0)
  })

  it('supports explicit inviteCode null (clear) and replacement in register/complete', async () => {
    const { user: inviterA } = await createTestUser('inviter-a@test.local', 'Inv#Pass-2026', 'user', 0)
    const { user: inviterB } = await createTestUser('inviter-b@test.local', 'Inv#Pass-2026', 'user', 0)
    await prisma.user.updateMany({
      where: { id: { in: [inviterA.id, inviterB.id] } },
      data: { emailVerified: new Date(), createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1_000) },
    })
    const codeA = await issueTestInviteCode(inviterA.id)
    const codeB = await issueTestInviteCode(inviterB.id)

    const { token } = await issueRegistrationTokenViaApi({
      email: 'replace-invite@test.local',
      inviteCode: codeA.code,
    })

    const inspect = await api.post('/api/auth/register/inspect').send({ token }).expect(200)
    expect(inspect.body.hasInviteCode).toBe(true)

    const res = await api
      .post('/api/auth/register/complete')
      .send({ token, password: 'Replace#Inv-2026', inviteCode: codeB.code })
      .expect(201)

    const rel = await prisma.inviteRelation.findUniqueOrThrow({ where: { inviteeId: res.body.user.id } })
    expect(rel.inviterId).toBe(inviterB.id)
    expect((await prisma.inviteCode.findUniqueOrThrow({ where: { id: codeA.id } })).status).toBe('active')
    expect((await prisma.inviteCode.findUniqueOrThrow({ where: { id: codeB.id } })).status).toBe('used')
  })

  it('does not burn the per-token completion rate-limit budget on correctable weak-password retries', async () => {
    const { token } = await issueRegistrationTokenViaApi({ email: 'token-budget@test.local' })
    config.abuseProtectionMode = 'enforce'
    config.abuseHashKey = Buffer.alloc(32, 5)
    config.redisEnabled = true
    config.redisRequired = true
    const redis = new InMemoryRedis()
    __setRedisForTests(redis)

    // 6 consecutive weak-password rejections must NOT exhaust the 5/15m per-token bucket.
    for (let i = 0; i < 6; i += 1) {
      await api
        .post('/api/auth/register/complete')
        .send({ token, password: 'password123' })
        .expect(400)
    }

    const tokenKeysBeforeCommit = [...redis.counts.keys()].filter(k => k.includes(':registration-complete:token:'))
    expect(tokenKeysBeforeCommit).toHaveLength(0)

    await api
      .post('/api/auth/register/complete')
      .send({ token, password: 'Strong#Final-2026!' })
      .expect(201)

    const tokenKeysAfterCommit = [...redis.counts.keys()].filter(k => k.includes(':registration-complete:token:'))
    expect(tokenKeysAfterCommit).toHaveLength(1)
    expect(tokenKeysAfterCommit[0]).not.toContain(token)
  })

  afterAll(async () => {
    if (config.redisEnabled) {
      await quitRedis()
    }
  })

  it('enforces the abuseLimiter token dimension with HMAC isolation', async () => {
    const redis = new InMemoryRedis()
    __setRedisForTests(redis)
    const limiter = createAbuseLimiter({ cacheKeyPrefix: 'tok-iso', hashKey: Buffer.alloc(32, 11) })
    const digest = 'f'.repeat(64)
    const bucket = { flow: 'registration-complete', dimension: 'token' as const, limit: 2, windowMs: 900_000 }

    expect((await limiter.consume(bucket, digest)).allowed).toBe(true)
    expect((await limiter.consume(bucket, digest)).allowed).toBe(true)
    expect((await limiter.consume(bucket, digest)).allowed).toBe(false)
    expect([...redis.counts.keys()][0]).not.toContain(digest)
  })

  it.runIf(config.redisEnabled === true)('enforces the abuseLimiter token dimension against live Redis with atomic TTL and HMAC key isolation', async () => {
    const redis = getRedis()
    expect(redis).not.toBeNull()
    const isolatedPrefix = `monexus:test:auth-tok-${randomUUID().slice(0, 12)}`
    const digest = 'd'.repeat(64)
    const limiter = createAbuseLimiter({
      cacheKeyPrefix: isolatedPrefix,
      hashKey: Buffer.alloc(32, 19),
    })
    const bucket = { flow: 'registration-complete', dimension: 'token' as const, limit: 2, windowMs: 60_000 }

    try {
      const r1 = await limiter.consume(bucket, digest)
      const r2 = await limiter.consume(bucket, digest)
      const r3 = await limiter.consume(bucket, digest)

      expect(r1.allowed).toBe(true)
      expect(r2.allowed).toBe(true)
      expect(r3.allowed).toBe(false)
      expect(r3.retryAfterSeconds).toBeGreaterThan(0)

      const keys = await (redis as unknown as { keys: (pattern: string) => Promise<string[]>; pttl: (key: string) => Promise<number> }).keys(`${isolatedPrefix}:*`)
      expect(keys).toHaveLength(1)
      expect(keys[0]).toContain(':abuse:v1:registration-complete:token:')
      expect(keys[0]).not.toContain(digest)

      const pttl = await (redis as unknown as { pttl: (key: string) => Promise<number> }).pttl(keys[0]!)
      expect(pttl).toBeGreaterThan(0)
      expect(pttl).toBeLessThanOrEqual(60_000)
    } finally {
      const cleanupKeys = await (redis as unknown as { keys: (pattern: string) => Promise<string[]> }).keys(`${isolatedPrefix}:*`)
      for (const k of cleanupKeys) {
        await redis!.del(k)
      }
    }
  })
})
