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
  startRegistrationMailWorker,
  stopRegistrationMailWorker,
} from '../modules/auth/registrationMailWorker.js'
import {
  refreshRegistrationMailMetrics,
  registrationMailBacklog,
  registrationMailOldestDueAgeSeconds,
  registrationMailWorkerExpected,
} from '../modules/auth/registrationMailMetrics.js'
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
    await stopRegistrationMailWorker()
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

  it('prevents an older in-flight SMTP delivery from invalidating a newer active link inside the post-SMTP transaction (P1-03)', async () => {
    let job1SentEntered!: () => void
    const job1InSmtp = new Promise<void>(resolve => { job1SentEntered = resolve })
    let releaseJob1Smtp!: () => void
    const job1Gate = new Promise<void>(resolve => { releaseJob1Smtp = resolve })

    const captured: MailMessage[] = []
    let sendCount = 0
    const controlledMailer: Mailer = {
      async send(msg: MailMessage) {
        sendCount += 1
        const seq = sendCount
        captured.push(msg)
        if (seq === 1) {
          // Pause Job #1 AFTER newerBeforeSend while SMTP is genuinely in flight.
          job1SentEntered()
          await job1Gate
        }
      },
    }
    __setMailerForTesting(controlledMailer)

    await api.post('/api/auth/register/start').send({ email: 'inflight-order@test.local' }).expect(202)
    await api.post('/api/auth/register/start').send({ email: 'inflight-order@test.local' }).expect(202)

    const job1 = await claimNextRegistrationMailJob()
    const job2 = await claimNextRegistrationMailJob()
    expect(job1).not.toBeNull()
    expect(job2).not.toBeNull()
    expect(job2!.id).toBeGreaterThan(job1!.id)

    // Start Job #1 so it passes newerBeforeSend and pauses mid-SMTP.
    const job1Promise = processRegistrationMailJob(job1!)
    await job1InSmtp

    // While Job #1 is still in SMTP, Job #2 sends and commits activation.
    await processRegistrationMailJob(job2!)
    const token1 = extractRegistrationTokenFromMail(captured[0]!)
    const token2 = extractRegistrationTokenFromMail(captured[1]!)

    // Now release Job #1's SMTP -> post-SMTP tx must hit `newerAfter` under lockRegistrationEmail.
    releaseJob1Smtp()
    await job1Promise

    const row1 = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: job1!.id } })
    const row2 = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: job2!.id } })
    expect(row1.deliveryStatus).toBe('suppressed')
    expect(row1.lastDeliveryError).toBe('SUPERSEDED')
    expect(row1.active).toBe(false)
    expect(row2.deliveryStatus).toBe('delivered')
    expect(row2.active).toBe(true)

    await api.post('/api/auth/register/complete').send({ token: token1, password: 'Old#Token-2026!' }).expect(400)
    await api.post('/api/auth/register/complete').send({ token: token2, password: 'New#Order-2026!' }).expect(201)
    expect(await prisma.user.count({ where: { email: 'inflight-order@test.local' } })).toBe(1)
  })

  it('serializes resend activation against completing the older active link via lockRegistrationEmail (P1-03)', async () => {
    const email = 'resend-vs-complete@test.local'
    const first = await issueRegistrationTokenViaApi({ email })

    let resendEnteredSmtp!: () => void
    const resendInSmtp = new Promise<void>(resolve => { resendEnteredSmtp = resolve })
    let releaseResendSmtp!: () => void
    const resendGate = new Promise<void>(resolve => { releaseResendSmtp = resolve })
    let resendMail: MailMessage | null = null

    __setMailerForTesting({
      async send(msg: MailMessage) {
        resendMail = msg
        resendEnteredSmtp()
        await resendGate
      },
    })

    await api.post('/api/auth/register/start').send({ email }).expect(202)
    const resendJob = await claimNextRegistrationMailJob()
    expect(resendJob).not.toBeNull()

    // Start resend worker until paused mid-SMTP, then race its activation commit against completeRegistration(first.token).
    const resendPromise = processRegistrationMailJob(resendJob!)
    await resendInSmtp

    let releaseRace!: () => void
    const raceBarrier = new Promise<void>(resolve => { releaseRace = resolve })
    const completeAttempt = (async () => {
      await raceBarrier
      return completeRegistration({ token: first.token, password: 'Race#Complete-2026!' })
    })()
    const resendCommit = (async () => {
      await raceBarrier
      releaseResendSmtp()
      await resendPromise
    })()
    releaseRace()

    const [completeSettled] = await Promise.allSettled([completeAttempt, resendCommit])
    const resendRow = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: resendJob!.id } })
    const resendToken = extractRegistrationTokenFromMail(resendMail!)

    if (completeSettled.status === 'fulfilled') {
      // Old token won first -> user created, resend suppressed as EMAIL_REGISTERED_CONCURRENTLY, resendToken rejected.
      expect(await prisma.user.count({ where: { email } })).toBe(1)
      expect(resendRow.deliveryStatus).toBe('suppressed')
      expect(resendRow.lastDeliveryError).toBe('EMAIL_REGISTERED_CONCURRENTLY')
      expect(resendRow.active).toBe(false)
      await api.post('/api/auth/register/complete').send({ token: resendToken, password: 'Second#Fail-2026!' }).expect(400)
    } else {
      // Resend activated first -> old token rejected, 0 users yet, resendToken succeeds cleanly for exactly 1 user.
      expect(await prisma.user.count({ where: { email } })).toBe(0)
      expect(resendRow.deliveryStatus).toBe('delivered')
      expect(resendRow.active).toBe(true)
      await api.post('/api/auth/register/complete').send({ token: resendToken, password: 'Second#Win-2026!' }).expect(201)
      expect(await prisma.user.count({ where: { email } })).toBe(1)
    }
  })

  it('prevents a stale worker whose non-final lease expired from overwriting a reclaimed delivery (P1-03)', async () => {
    let worker1Entered!: () => void
    const worker1InSmtp = new Promise<void>(resolve => { worker1Entered = resolve })
    let releaseWorker1!: () => void
    const worker1Gate = new Promise<void>(resolve => { releaseWorker1 = resolve })

    const captured: MailMessage[] = []
    let calls = 0
    __setMailerForTesting({
      async send(msg: MailMessage) {
        calls += 1
        captured.push(msg)
        if (calls === 1) {
          worker1Entered()
          await worker1Gate
        }
      },
    })

    const email = 'lease-reclaim@test.local'
    await api.post('/api/auth/register/start').send({ email }).expect(202)
    const firstClaim = await claimNextRegistrationMailJob()
    expect(firstClaim).not.toBeNull()
    expect(firstClaim!.deliveryAttempts).toBe(1)

    // Worker 1 stalls inside SMTP.
    const worker1Promise = processRegistrationMailJob(firstClaim!)
    await worker1InSmtp

    // Lease expires on non-final attempt 1 -> Worker 2 reclaims on attempt 2 and finishes cleanly.
    await prisma.pendingRegistration.update({
      where: { id: firstClaim!.id },
      data: { leaseUntil: new Date(Date.now() - 1_000) },
    })
    const secondClaim = await claimNextRegistrationMailJob()
    expect(secondClaim).not.toBeNull()
    expect(secondClaim!.id).toBe(firstClaim!.id)
    expect(secondClaim!.deliveryAttempts).toBe(2)
    expect(secondClaim!.leaseToken).not.toBe(firstClaim!.leaseToken)

    await processRegistrationMailJob(secondClaim!)
    const rowAfterWorker2 = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: firstClaim!.id } })
    expect(rowAfterWorker2.deliveryStatus).toBe('delivered')
    expect(rowAfterWorker2.active).toBe(true)
    const token2Hash = rowAfterWorker2.tokenHash

    // Now stale Worker 1 wakes up and tries to commit its own tokenHash under expired leaseToken1.
    releaseWorker1()
    await worker1Promise

    const rowAfterStale = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: firstClaim!.id } })
    expect(rowAfterStale.deliveryStatus).toBe('delivered')
    expect(rowAfterStale.active).toBe(true)
    expect(rowAfterStale.tokenHash).toBe(token2Hash)

    const token1 = extractRegistrationTokenFromMail(captured[0]!)
    const token2 = extractRegistrationTokenFromMail(captured[1]!)
    await api.post('/api/auth/register/complete').send({ token: token1, password: 'Stale#Pass-2026!' }).expect(400)
    await api.post('/api/auth/register/complete').send({ token: token2, password: 'Fresh#Pass-2026!' }).expect(201)
  })

  it('suppresses activation when registration is disabled or candidate expires mid-SMTP (P1-03)', async () => {
    // Subcase A: registrationEnabled flipped to 0 while SMTP is in flight.
    {
      let entered!: () => void
      const inSmtp = new Promise<void>(resolve => { entered = resolve })
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      let mail: MailMessage | null = null
      __setMailerForTesting({
        async send(msg: MailMessage) {
          mail = msg
          entered()
          await gate
        },
      })

      await api.post('/api/auth/register/start').send({ email: 'mid-smtp-disabled@test.local' }).expect(202)
      const job = await claimNextRegistrationMailJob()
      const promise = processRegistrationMailJob(job!)
      await inSmtp

      await prisma.systemConfig.upsert({
        where: { key: 'registrationEnabled' },
        update: { value: 0 },
        create: { key: 'registrationEnabled', value: 0 },
      })
      release()
      await promise

      const row = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: job!.id } })
      expect(row.deliveryStatus).toBe('suppressed')
      expect(row.lastDeliveryError).toBe('REGISTRATION_DISABLED')
      expect(row.active).toBe(false)
      expect(extractRegistrationTokenFromMail(mail!)).toBeTruthy()

      await prisma.systemConfig.upsert({
        where: { key: 'registrationEnabled' },
        update: { value: 1 },
        create: { key: 'registrationEnabled', value: 1 },
      })
    }

    // Subcase B: candidate expires while SMTP is in flight.
    {
      let entered!: () => void
      const inSmtp = new Promise<void>(resolve => { entered = resolve })
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      let mail: MailMessage | null = null
      __setMailerForTesting({
        async send(msg: MailMessage) {
          mail = msg
          entered()
          await gate
        },
      })

      await api.post('/api/auth/register/start').send({ email: 'mid-smtp-expired@test.local' }).expect(202)
      const job = await claimNextRegistrationMailJob()
      const promise = processRegistrationMailJob(job!)
      await inSmtp

      await prisma.pendingRegistration.update({
        where: { id: job!.id },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      })
      release()
      await promise

      const row = await prisma.pendingRegistration.findUniqueOrThrow({ where: { id: job!.id } })
      expect(row.deliveryStatus).toBe('suppressed')
      expect(row.lastDeliveryError).toBe('EXPIRED')
      expect(row.active).toBe(false)
      await api
        .post('/api/auth/register/complete')
        .send({ token: extractRegistrationTokenFromMail(mail!), password: 'Expired#Pass-2026!' })
        .expect(400)
    }
  })

  it('starts real worker loop, drains in-flight SMTP cleanly on stop(), and refreshes DB-backed scrape metrics (P1-03, P2-04)', async () => {
    let entered!: () => void
    const inSmtp = new Promise<void>(resolve => { entered = resolve })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })

    __setMailerForTesting({
      async send(_msg: MailMessage) {
        entered()
        await gate
      },
    })

    const email = 'graceful-shutdown@test.local'
    await api.post('/api/auth/register/start').send({ email }).expect(202)

    // Before worker starts, DB-backed scrape collector reports backlog=1 directly from PostgreSQL.
    await prisma.pendingRegistration.updateMany({
      where: { email },
      data: { nextAttemptAt: new Date(Date.now() - 150_000) },
    })
    await refreshRegistrationMailMetrics(true)
    expect((await registrationMailBacklog.get()).values[0]?.value).toBe(1)
    expect((await registrationMailOldestDueAgeSeconds.get()).values[0]?.value).toBeGreaterThanOrEqual(140)
    expect((await registrationMailWorkerExpected.get()).values[0]?.value).toBe(1)

    // Start the real background worker; wait until it claims the row and enters SMTP.
    startRegistrationMailWorker()
    await inSmtp

    // Request graceful shutdown while SMTP is in flight; stop() must wait for completion.
    let stopResolved = false
    const stopPromise = stopRegistrationMailWorker().then(() => { stopResolved = true })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(stopResolved).toBe(false)

    release()
    await stopPromise
    expect(stopResolved).toBe(true)

    const row = await prisma.pendingRegistration.findFirstOrThrow({ where: { email } })
    expect(row.deliveryStatus).toBe('delivered')
    expect(row.active).toBe(true)

    await refreshRegistrationMailMetrics(true)
    expect((await registrationMailBacklog.get()).values[0]?.value).toBe(0)
    expect((await registrationMailOldestDueAgeSeconds.get()).values[0]?.value).toBe(0)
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
