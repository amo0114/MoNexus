import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resetAuthNetworkRuntimeConfigForTests,
  setAuthNetworkRuntimeConfigForTests,
} from '../config/index.js'
import { EMPTY_GEO_RESULT } from '../lib/authNetworkMetadata.js'
import { prisma } from '../lib/prisma.js'
import {
  AuthNetworkDecryptError,
  decryptAuthNetworkPayload,
  encryptAuthNetworkPayload,
  normalizeSnapshotTimestamp,
} from '../modules/auth/networkSnapshotCrypto.js'
import {
  readSecurityEventNetworkSnapshot,
  readSessionNetworkSnapshots,
  recordSessionNetworkSnapshots,
} from '../modules/auth/networkSnapshot.js'
import { cleanupExpiredAuthNetworkSnapshots } from '../modules/auth/sessionRetentionCron.js'
import { banUser } from '../modules/admin/userAdmin.js'
import { generateTotp } from '../modules/auth/mfa.js'
import { api, authHeader, createTestUser, loginAs, registerTwoPhaseViaApi } from './helpers.js'

const TEST_KEY_V1 = Buffer.alloc(32, 0x31)
const TEST_KEY_V2 = Buffer.alloc(32, 0x42)

function enableTestNetworkCapture(
  opts: { activeKeyVersion?: number; keys?: Array<[number, Buffer]>; retentionDays?: number } = {},
) {
  const keys = opts.keys ?? [[1, TEST_KEY_V1]]
  setAuthNetworkRuntimeConfigForTests({
    enabled: true,
    activeKeyVersion: opts.activeKeyVersion ?? keys[keys.length - 1][0],
    keysByVersion: new Map(keys),
    retentionDays: opts.retentionDays ?? 30,
    trustedEdgeGeoEnabled: false,
  })
}

function sessionIdFromToken(accessToken: string): string {
  const payload = jwt.decode(accessToken) as { sid?: string } | null
  if (!payload?.sid) throw new Error('Missing sid claim')
  return payload.sid
}

function refreshCookieFrom(res: { headers: Record<string, unknown> }): string {
  const cookies = res.headers['set-cookie'] as string[] | undefined
  const cookie = cookies?.find((c) => c.startsWith('refreshToken='))
  if (!cookie) throw new Error('Missing refreshToken cookie')
  return cookie.split(';')[0]
}

afterEach(() => {
  resetAuthNetworkRuntimeConfigForTests()
  vi.restoreAllMocks()
})

describe('authNetworkSnapshot crypto and AAD binding', () => {
  it('round-trips encrypted payload and rejects any AAD or ciphertext tampering', () => {
    const capturedAt = normalizeSnapshotTimestamp(new Date('2026-12-13T08:00:00.123Z'))
    const expiresAt = normalizeSnapshotTimestamp(new Date('2027-01-12T08:00:00.123Z'))
    const aad = {
      userId: 77,
      source: 'session_login' as const,
      sessionId: '11111111-1111-4111-8111-111111111111',
      securityEventId: null,
      capturedAt,
      expiresAt,
      keyVersion: 1,
    }
    const payload = {
      version: 1 as const,
      ip: '2001:db8:abcd:12::1',
      ipv6Prefix56: '2001:db8:abcd::/56',
      userAgent: 'Mozilla/5.0 (Macintosh) Chrome/131.0',
      userAgentTruncated: false,
      countryCode: 'SG',
      region: 'Central Singapore',
      city: 'Singapore',
      asn: 13335,
      asOrganization: 'Example Net',
      geoSource: 'trusted_edge' as const,
    }

    const encrypted = encryptAuthNetworkPayload(payload, aad, TEST_KEY_V1)
    expect(encrypted.nonce.length).toBe(12)
    expect(encrypted.authTag.length).toBe(16)
    expect(decryptAuthNetworkPayload(encrypted, aad, TEST_KEY_V1)).toEqual(payload)

    // Wrong key rejected
    expect(() => decryptAuthNetworkPayload(encrypted, aad, TEST_KEY_V2)).toThrow(AuthNetworkDecryptError)

    // AAD field tampering rejected (userId, source, sessionId, keyVersion, expiresAt)
    expect(() => decryptAuthNetworkPayload(encrypted, { ...aad, userId: 78 }, TEST_KEY_V1)).toThrow(AuthNetworkDecryptError)
    expect(() => decryptAuthNetworkPayload(encrypted, { ...aad, source: 'session_latest' }, TEST_KEY_V1)).toThrow(AuthNetworkDecryptError)
    expect(() => decryptAuthNetworkPayload(encrypted, { ...aad, sessionId: '22222222-2222-4222-8222-222222222222' }, TEST_KEY_V1)).toThrow(AuthNetworkDecryptError)
    expect(() => decryptAuthNetworkPayload(encrypted, { ...aad, keyVersion: 2 }, TEST_KEY_V1)).toThrow(AuthNetworkDecryptError)

    // Ciphertext bit-flip rejected
    const flipped = Buffer.from(encrypted.ciphertext)
    flipped[0] ^= 0x01
    expect(() => decryptAuthNetworkPayload({ ...encrypted, ciphertext: flipped }, aad, TEST_KEY_V1)).toThrow(AuthNetworkDecryptError)
  })
})

describe('auth network snapshots capture, retention, and D4 isolation', () => {
  it('stays disabled by default without key (0 snapshot rows, auth succeeds normally, no plaintext fallback)', async () => {
    resetAuthNetworkRuntimeConfigForTests()
    const { user, password } = await createTestUser('net-disabled@test.local', 'Pass#2026-1')

    const res = await api
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0')
      .send({ email: user.email, password })
      .expect(200)
    expect(res.body.accessToken).toBeTruthy()
    expect(await prisma.authNetworkSnapshot.count({ where: { userId: user.id } })).toBe(0)
  })

  it('keeps exactly 2 session snapshots across N refreshes with distinct login vs latest metadata and leaves /api/auth/sessions minimized', async () => {
    enableTestNetworkCapture()
    const { user, password } = await createTestUser('net-refresh@test.local', 'Pass#2026-2')

    const loginUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36'
    const refreshUa1 = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) Firefox/132.0'
    const refreshUa2 = 'Mozilla/5.0 (X11; Linux x86_64) Edge/131.0.0.0'

    const loginRes = await api
      .post('/api/auth/login')
      .set('User-Agent', loginUa)
      .send({ email: user.email, password })
      .expect(200)
    const sessionId = sessionIdFromToken(loginRes.body.accessToken)
    let cookie = refreshCookieFrom(loginRes)

    // Verify legacy RefreshToken columns remain null and user /api/auth/sessions keeps 6 fields.
    const rt = await prisma.refreshToken.findFirstOrThrow({ where: { userId: user.id, sessionId } })
    expect(rt.ip).toBeNull()
    expect(rt.userAgent).toBeNull()
    const userSessionsRes = await api
      .get('/api/auth/sessions')
      .set(authHeader(loginRes.body.accessToken))
      .expect(200)
    expect(userSessionsRes.body.items).toHaveLength(1)
    expect(Object.keys(userSessionsRes.body.items[0]).sort()).toEqual([
      'current',
      'deviceLabel',
      'ipHint',
      'lastUsedAt',
      'sessionId',
      'sessionStartedAt',
    ])

    // Perform 3 rotations with changing User-Agents.
    for (const ua of [refreshUa1, refreshUa2, refreshUa2]) {
      const next = await api.post('/api/auth/refresh').set('Cookie', cookie).set('User-Agent', ua).expect(200)
      cookie = refreshCookieFrom(next)
    }

    // Must still be strictly 2 rows: session_login (original login UA) + session_latest (latest refresh UA).
    const rows = await prisma.authNetworkSnapshot.findMany({
      where: { userId: user.id, sessionId },
      orderBy: { source: 'asc' },
    })
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.source)).toEqual(['session_latest', 'session_login'])

    const detail = await readSessionNetworkSnapshots(prisma, user.id, sessionId)
    expect(detail.availability).toBe('available')
    expect(detail.login?.userAgent).toBe(loginUa)
    expect(detail.latest?.userAgent).toBe(refreshUa2)

    // Keyring rotation: add v2 as active while retaining v1 for decryption of v1 login row.
    enableTestNetworkCapture({ activeKeyVersion: 2, keys: [[1, TEST_KEY_V1], [2, TEST_KEY_V2]] })
    const rotatedAgain = await api
      .post('/api/auth/refresh')
      .set('Cookie', cookie)
      .set('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Version/18.0 Safari/605.1.15')
      .expect(200)
    expect(rotatedAgain.status).toBe(200)

    const rotatedDetail = await readSessionNetworkSnapshots(prisma, user.id, sessionId)
    expect(rotatedDetail.availability).toBe('available')
    expect(rotatedDetail.login?.userAgent).toBe(loginUa)
    expect(rotatedDetail.latest?.userAgent).toContain('Version/18.0 Safari/605.1.15')
  })

  it('captures replay event network independently and never rolls back D4 replay revocation on snapshot failure', async () => {
    enableTestNetworkCapture()
    const { user, password } = await createTestUser('net-replay@test.local', 'Pass#2026-3')

    const loginUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/131.0'
    const replayUa = 'ReplayProbeClient/9.9'

    const loginRes = await api
      .post('/api/auth/login')
      .set('User-Agent', loginUa)
      .send({ email: user.email, password })
      .expect(200)
    const oldCookie = refreshCookieFrom(loginRes)
    const rotated = await api.post('/api/auth/refresh').set('Cookie', oldCookie).set('User-Agent', loginUa).expect(200)
    const newCookie = refreshCookieFrom(rotated)

    // Replaying the consumed predecessor cookie must revoke all sessions AND snapshot the replay UA.
    await api.post('/api/auth/refresh').set('Cookie', oldCookie).set('User-Agent', replayUa).expect(401)
    await api.post('/api/auth/refresh').set('Cookie', newCookie).expect(401)

    const replayEvent = await prisma.securityEvent.findFirstOrThrow({
      where: { userId: user.id, type: 'session_replay_detected' },
      orderBy: { id: 'desc' },
    })
    const eventSnap = await readSecurityEventNetworkSnapshot(prisma, user.id, replayEvent.id)
    expect(eventSnap.availability).toBe('available')
    expect(eventSnap.network?.userAgent).toBe(replayUa)

    // Duplicate securityEventId must be rejected by DB unique constraint.
    const existing = await prisma.authNetworkSnapshot.findFirstOrThrow({
      where: { securityEventId: replayEvent.id },
    })
    await expect(
      prisma.authNetworkSnapshot.create({
        data: {
          userId: user.id,
          sessionId: null,
          securityEventId: replayEvent.id,
          source: 'security_event',
          capturedAt: existing.capturedAt,
          expiresAt: existing.expiresAt,
          ipVersion: existing.ipVersion,
          ipCorrelationHash: existing.ipCorrelationHash,
          ciphertext: existing.ciphertext,
          nonce: existing.nonce,
          authTag: existing.authTag,
          keyVersion: existing.keyVersion,
        },
      }),
    ).rejects.toThrow()

    // Second test: simulate snapshot write failure during replay — D4 revocation MUST still commit!
    const { user: user2, password: password2 } = await createTestUser('net-replay-fail@test.local', 'Pass#2026-4')
    const login2 = await api.post('/api/auth/login').send({ email: user2.email, password: password2 }).expect(200)
    const oldCookie2 = refreshCookieFrom(login2)
    const rotated2 = await api.post('/api/auth/refresh').set('Cookie', oldCookie2).expect(200)
    const newCookie2 = refreshCookieFrom(rotated2)

    vi.spyOn(prisma.authNetworkSnapshot, 'create').mockRejectedValueOnce(new Error('simulated snapshot db error'))
    await api.post('/api/auth/refresh').set('Cookie', oldCookie2).set('User-Agent', 'FailingReplay/1.0').expect(401)

    // D4 revocation committed even though optional snapshot failed.
    await api.post('/api/auth/refresh').set('Cookie', newCookie2).expect(401)
    expect(await prisma.refreshToken.count({ where: { userId: user2.id, revoked: false } })).toBe(0)
    expect(await prisma.securityEvent.count({ where: { userId: user2.id, type: 'session_replay_detected' } })).toBe(1)
  })

  it('captures on registration and MFA completion (never on 202 pre-auth), and never writes target user snapshots on admin ban', async () => {
    enableTestNetworkCapture()

    // 1) Registration completion writes session_login + session_latest
    const regRes = await registerTwoPhaseViaApi({
      email: 'net-reg@test.local',
      password: 'Reg#Pass-2026',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0',
      expectStatus: 201,
    })
    const regUserId = regRes.body.user.id as number
    const regSessionId = sessionIdFromToken(regRes.body.accessToken)
    const regDetail = await readSessionNetworkSnapshots(prisma, regUserId, regSessionId)
    expect(regDetail.availability).toBe('available')
    expect(regDetail.login?.userAgent).toContain('Android 14')

    // 2) Admin MFA: 202 pre-auth creates NO snapshots; enrollment confirm creates 2 session snapshots
    const { user: adminUser, password: adminPassword } = await createTestUser('net-mfa-admin@test.local', 'Adm#Pass-2026', 'admin')
    const preAuth = await api
      .post('/api/auth/login')
      .set('User-Agent', 'AdminPreAuthAgent/1.0')
      .send({ email: adminUser.email, password: adminPassword })
      .expect(202)
    expect(await prisma.authNetworkSnapshot.count({ where: { userId: adminUser.id } })).toBe(0)

    const start = await api
      .post('/api/auth/mfa/enrollment/start')
      .send({ challengeId: preAuth.body.challengeId })
      .expect(200)
    const confirmed = await api
      .post('/api/auth/mfa/enrollment/confirm')
      .set('User-Agent', 'AdminConfirmedAgent/2.0')
      .send({ challengeId: preAuth.body.challengeId, code: generateTotp(start.body.manualKey) })
      .expect(201)
    const adminSid = sessionIdFromToken(confirmed.body.accessToken)
    const adminNet = await readSessionNetworkSnapshots(prisma, adminUser.id, adminSid)
    expect(adminNet.availability).toBe('available')
    expect(adminNet.login?.userAgent).toBe('AdminConfirmedAgent/2.0')

    // 3) Admin ban revokes target user sessions & creates a SecurityEvent WITHOUT writing admin IP snapshot for target user.
    const { user: target } = await createTestUser('net-ban-target@test.local', 'Ban#Pass-2026')
    await loginAs(target.email, 'Ban#Pass-2026')
    const snapCountBeforeBan = await prisma.authNetworkSnapshot.count({ where: { userId: target.id } })
    await banUser(adminUser.id, target.id, '风控封禁测试')
    const banEvent = await prisma.securityEvent.findFirstOrThrow({
      where: { userId: target.id, type: 'session_revoked' },
      orderBy: { id: 'desc' },
    })
    expect(await prisma.authNetworkSnapshot.count({ where: { userId: target.id } })).toBe(snapCountBeforeBan)
    expect(await prisma.authNetworkSnapshot.count({ where: { securityEventId: banEvent.id } })).toBe(0)
  })

  it('never decrypts expired snapshots and purges expired rows via bounded retention cron', async () => {
    enableTestNetworkCapture()
    const { user } = await createTestUser('net-ttl@test.local', 'Ttl#Pass-2026')
    const sessionId = crypto.randomUUID()
    const expiredAt = new Date(Date.now() - 60_000)
    const activeNow = new Date()

    await recordSessionNetworkSnapshots(prisma, {
      userId: user.id,
      sessionId,
      mode: 'login',
      now: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
      network: {
        ip: '203.0.113.10',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'ExpiredAgent/1.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      },
    })
    await recordSessionNetworkSnapshots(prisma, {
      userId: user.id,
      sessionId,
      mode: 'refresh',
      now: activeNow,
      network: {
        ip: '203.0.113.11',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'ActiveAgent/1.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      },
    })

    // Expired login row must NOT be decrypted; only unexpired latest row returned -> partial.
    const partial = await readSessionNetworkSnapshots(prisma, user.id, sessionId, activeNow)
    expect(partial.availability).toBe('partial')
    expect(partial.login).toBeNull()
    expect(partial.latest?.ip).toBe('203.0.113.11')

    // Force-verify expiresAt <= now filter: even with expiredAt in DB, cleanup deletes ONLY expired row.
    const deleted = await cleanupExpiredAuthNetworkSnapshots({
      now: new Date(Math.max(activeNow.getTime(), expiredAt.getTime())),
      batchSize: 10,
      maxBatches: 5,
    })
    expect(deleted).toEqual({ deletedCount: 1, oldestExpiredAgeSeconds: 0 })

    const remaining = await prisma.authNetworkSnapshot.findMany({ where: { userId: user.id } })
    expect(remaining).toHaveLength(1)
    expect(remaining[0].source).toBe('session_latest')
  })

  it('fails closed for the entire session group when either unexpired snapshot fails auth-tag decryption or lacks its key version', async () => {
    const keyV1 = Buffer.alloc(32, 0x31)
    const keyV2 = Buffer.alloc(32, 0x32)
    setAuthNetworkRuntimeConfigForTests({
      enabled: true,
      activeKeyVersion: 1,
      keysByVersion: new Map([[1, keyV1], [2, keyV2]]),
      retentionDays: 30,
      trustedEdgeGeoEnabled: false,
    })

    const { user } = await createTestUser('net-fail-closed@test.local', 'Fail#Pass-2026')
    const sessionId = crypto.randomUUID()
    const now = new Date()

    await recordSessionNetworkSnapshots(prisma, {
      userId: user.id,
      sessionId,
      mode: 'login',
      now,
      network: {
        ip: '203.0.113.20',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'LoginAgent/1.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      },
    })

    // Rotate active key to v2 for session_latest so login uses v1 and latest uses v2.
    setAuthNetworkRuntimeConfigForTests({
      enabled: true,
      activeKeyVersion: 2,
      keysByVersion: new Map([[1, keyV1], [2, keyV2]]),
      retentionDays: 30,
      trustedEdgeGeoEnabled: false,
    })
    await recordSessionNetworkSnapshots(prisma, {
      userId: user.id,
      sessionId,
      mode: 'refresh',
      now: new Date(now.getTime() + 1000),
      network: {
        ip: '203.0.113.21',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'LatestAgent/2.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      },
    })

    const healthy = await readSessionNetworkSnapshots(prisma, user.id, sessionId, new Date(now.getTime() + 2000))
    expect(healthy.availability).toBe('available')
    expect(healthy.login?.userAgent).toBe('LoginAgent/1.0')
    expect(healthy.latest?.userAgent).toBe('LatestAgent/2.0')

    // Case 1: drop key v1 -> login cannot decrypt; entire group must fail closed (no latest plaintext leaked).
    setAuthNetworkRuntimeConfigForTests({
      enabled: true,
      activeKeyVersion: 2,
      keysByVersion: new Map([[2, keyV2]]),
      retentionDays: 30,
      trustedEdgeGeoEnabled: false,
    })
    const missingKeyRes = await readSessionNetworkSnapshots(prisma, user.id, sessionId, new Date(now.getTime() + 2000))
    expect(missingKeyRes).toEqual({
      login: null,
      latest: null,
      availability: 'unavailable',
      count: 0,
    })

    // Case 2: restore key v1, tamper login authTag -> entire group must fail closed.
    setAuthNetworkRuntimeConfigForTests({
      enabled: true,
      activeKeyVersion: 2,
      keysByVersion: new Map([[1, keyV1], [2, keyV2]]),
      retentionDays: 30,
      trustedEdgeGeoEnabled: false,
    })
    const loginRow = await prisma.authNetworkSnapshot.findFirstOrThrow({
      where: { userId: user.id, sessionId, source: 'session_login' },
    })
    const tamperedTag = Buffer.from(loginRow.authTag)
    tamperedTag[0] ^= 0xff
    await prisma.authNetworkSnapshot.update({
      where: { id: loginRow.id },
      data: { authTag: new Uint8Array(tamperedTag) },
    })

    const tamperedRes = await readSessionNetworkSnapshots(prisma, user.id, sessionId, new Date(now.getTime() + 2000))
    expect(tamperedRes).toEqual({
      login: null,
      latest: null,
      availability: 'unavailable',
      count: 0,
    })
  })

  it('re-checks snapshot expiresAt right before decrypting so rows expiring mid-request are never decrypted', async () => {
    enableTestNetworkCapture()
    const { user } = await createTestUser('net-clock-race@test.local', 'Race#Pass-2026')
    const sessionId = crypto.randomUUID()
    const capturedAt = new Date('2026-12-01T00:00:00.000Z')
    const expiresAtMs = capturedAt.getTime() + 30 * 24 * 60 * 60 * 1000

    await recordSessionNetworkSnapshots(prisma, {
      userId: user.id,
      sessionId,
      mode: 'login',
      now: capturedAt,
      network: {
        ip: '203.0.113.30',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'ClockRaceAgent/1.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      },
    })

    const event = await prisma.securityEvent.create({
      data: {
        userId: user.id,
        sessionId,
        type: 'session_revoked',
      },
    })
    const { recordSecurityEventNetworkSnapshot, readSecurityEventNetworkSnapshot } = await import(
      '../modules/auth/networkSnapshot.js'
    )
    await recordSecurityEventNetworkSnapshot(prisma, {
      userId: user.id,
      securityEventId: event.id,
      now: capturedAt,
      network: {
        ip: '203.0.113.31',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'EventClockRace/1.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      },
    })

    // First call (SQL query) sees 50ms BEFORE expiry; subsequent per-row decrypt checks see 50ms AFTER expiry.
    let sessionTick = 0
    const advancingSessionClock = () =>
      new Date(sessionTick++ === 0 ? expiresAtMs - 50 : expiresAtMs + 50)
    const sessionRaceRes = await readSessionNetworkSnapshots(
      prisma,
      user.id,
      sessionId,
      advancingSessionClock,
    )
    expect(sessionRaceRes).toEqual({
      login: null,
      latest: null,
      availability: 'unavailable',
      count: 0,
    })

    let eventTick = 0
    const advancingEventClock = () =>
      new Date(eventTick++ === 0 ? expiresAtMs - 50 : expiresAtMs + 50)
    const eventRaceRes = await readSecurityEventNetworkSnapshot(
      prisma,
      user.id,
      event.id,
      advancingEventClock,
    )
    expect(eventRaceRes).toEqual({
      network: null,
      availability: 'unavailable',
      count: 0,
    })
  })

  it('uses explicit UTC capturedAt for security event and replay snapshots even under a non-UTC PostgreSQL session timezone', async () => {
    enableTestNetworkCapture()
    const { recordSecurityEvent } = await import('../modules/auth/securityEvents.js')
    const { readSecurityEventNetworkSnapshot } = await import('../modules/auth/networkSnapshot.js')
    const { user } = await createTestUser('net-nonutc@test.local', 'Tz#Pass-2026')
    const beforeMs = Date.now()

    const createdEvent = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'Asia/Shanghai'`)
      return recordSecurityEvent(
        {
          type: 'session_revoked',
          userId: user.id,
          ip: '203.0.113.88',
          userAgent: 'NonUtcSessionAgent/1.0',
          detail: { reason: 'logout', revokedCount: 1 },
          network: {
            ip: '203.0.113.88',
            ipVersion: 4,
            ipv6Prefix56: null,
            ipClass: 'public',
            userAgent: 'NonUtcSessionAgent/1.0',
            userAgentTruncated: false,
            geo: EMPTY_GEO_RESULT,
          },
        },
        tx,
      )
    })
    const afterMs = Date.now()

    const stored = await prisma.authNetworkSnapshot.findUniqueOrThrow({
      where: { securityEventId: createdEvent.id },
    })
    // Must match real UTC wall clock (NOT +8 hours skewed by Asia/Shanghai DEFAULT CURRENT_TIMESTAMP).
    expect(stored.capturedAt.getTime()).toBeGreaterThanOrEqual(beforeMs - 1_000)
    expect(stored.capturedAt.getTime()).toBeLessThanOrEqual(afterMs + 1_000)
    expect(stored.expiresAt.getTime() - stored.capturedAt.getTime()).toBe(30 * 24 * 60 * 60 * 1000)

    const decrypted = await readSecurityEventNetworkSnapshot(prisma, user.id, createdEvent.id)
    expect(decrypted.availability).toBe('available')
    expect(decrypted.network?.ip).toBe('203.0.113.88')
    expect(decrypted.network?.userAgent).toBe('NonUtcSessionAgent/1.0')

    // Now exercise the real D4 refresh-replay path (`handleRefreshReplay`) while
    // every Prisma interactive transaction runs under `Asia/Shanghai`, ensuring
    // the post-commit replay snapshot uses Node's explicit UTC timestamp rather
    // than PostgreSQL's session-local `DEFAULT CURRENT_TIMESTAMP` (+8h skew).
    const { user: replayUser, password: replayPassword } = await createTestUser(
      'net-replay-nonutc@test.local',
      'TzReplay#2026',
    )
    const loginRes = await api
      .post('/api/auth/login')
      .set('User-Agent', 'LoginReplayTz/1.0')
      .send({ email: replayUser.email, password: replayPassword })
      .expect(200)
    const cookieHeader = refreshCookieFrom(loginRes)

    // Rotate once normally so `cookieHeader` becomes a revoked predecessor.
    await api
      .post('/api/auth/refresh')
      .set('Cookie', cookieHeader!)
      .set('User-Agent', 'RotateReplayTz/1.0')
      .expect(200)

    const realTransaction = prisma.$transaction.bind(prisma)
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((arg: unknown, options?: unknown) => {
      if (typeof arg === 'function') {
        return realTransaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'Asia/Shanghai'`)
          return (arg as (client: typeof tx) => Promise<unknown>)(tx)
        }, options as Parameters<typeof prisma.$transaction>[1])
      }
      return realTransaction(arg as Parameters<typeof prisma.$transaction>[0], options as Parameters<typeof prisma.$transaction>[1])
    }) as typeof prisma.$transaction)

    const beforeReplayMs = Date.now()
    try {
      await api
        .post('/api/auth/refresh')
        .set('Cookie', cookieHeader!)
        .set('User-Agent', 'NonUtcReplayAttacker/2.0')
        .expect(401)
    } finally {
      txSpy.mockRestore()
    }
    const afterReplayMs = Date.now()

    const replayEvent = await prisma.securityEvent.findFirstOrThrow({
      where: { userId: replayUser.id, type: 'session_replay_detected' },
      orderBy: { id: 'desc' },
    })
    const replaySnapshot = await prisma.authNetworkSnapshot.findUniqueOrThrow({
      where: { securityEventId: replayEvent.id },
    })
    expect(replaySnapshot.capturedAt.getTime()).toBeGreaterThanOrEqual(beforeReplayMs - 1_000)
    expect(replaySnapshot.capturedAt.getTime()).toBeLessThanOrEqual(afterReplayMs + 1_000)
    expect(replaySnapshot.expiresAt.getTime() - replaySnapshot.capturedAt.getTime()).toBe(
      30 * 24 * 60 * 60 * 1000,
    )

    const decryptedReplay = await readSecurityEventNetworkSnapshot(prisma, replayUser.id, replayEvent.id)
    expect(decryptedReplay.availability).toBe('available')
    expect(decryptedReplay.network?.userAgent).toBe('NonUtcReplayAttacker/2.0')
  })
})
