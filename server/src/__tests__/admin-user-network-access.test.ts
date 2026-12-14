import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import Ajv from 'ajv'
import jwt from 'jsonwebtoken'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app } from '../app.js'
import {
  config,
  resetAuthNetworkRuntimeConfigForTests,
  setAuthNetworkRuntimeConfigForTests,
} from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { hashRefreshToken } from '../modules/auth/sessionIssuance.js'
import { PERMISSIONS, setAuthorization } from '../modules/adminAuthorization/service.js'
import {
  getAdminUserSecurityEventNetwork,
  getAdminUserSessionNetwork,
} from '../modules/admin/userQueries.js'
import { api, authHeader, createTestUser, loginAs } from './helpers.js'

const TEST_KEY = Buffer.alloc(32, 0x55)

function enableTestNetworkCapture() {
  setAuthNetworkRuntimeConfigForTests({
    enabled: true,
    activeKeyVersion: 1,
    keysByVersion: new Map([[1, TEST_KEY]]),
    retentionDays: 30,
    trustedEdgeGeoEnabled: false,
  })
}

function sidOf(accessToken: string): string {
  return (jwt.decode(accessToken) as { sid: string }).sid
}

function refreshCookieOf(res: { headers: Record<string, unknown> }): string {
  const cookies = res.headers['set-cookie'] as string[] | undefined
  const match = cookies?.find((c) => c.startsWith('refreshToken='))
  if (!match) throw new Error('Missing refreshToken cookie')
  return match.split(';')[0]
}

async function createSuperAdmin(email = 'net-super@test.local') {
  const { user, password } = await createTestUser(email, 'Super#Pass-2026', 'admin')
  const login = await loginAs(user.email, password)
  return { user, ...login }
}

async function createOperator(
  superAdminId: number,
  email: string,
  permissions: typeof PERMISSIONS[number][],
) {
  const { user, password } = await createTestUser(email, 'Oper#Pass-2026', 'admin')
  await setAuthorization(superAdminId, user.id, `grant-${user.id}`, {
    tier: 'operator',
    expectedVersion: 0,
    permissions: [...permissions],
    reason: '测试细粒度网络权限矩阵',
  })
  const login = await loginAs(user.email, password)
  return { user, ...login }
}

afterEach(() => {
  resetAuthNetworkRuntimeConfigForTests()
  vi.restoreAllMocks()
})

describe('admin user sessions & security-events summaries and gated network access', () => {
  it('groups session families via window SQL with deviceLabel, ipHint, active-row precedence, non-rotation revokeReason, legacy admin cutoff, and cursor pagination', async () => {
    const sup = await createSuperAdmin('net-sessions-super@test.local')
    const { user } = await createTestUser('net-sessions-user@test.local', 'User#Pass-2026')
    const { user: legacyAdmin } = await createTestUser('net-legacy-admin@test.local', 'Adm#Pass-2026', 'admin')

    const now = Date.now()
    const activeFamily = crypto.randomUUID()
    const revokedFamily = crypto.randomUUID()
    const sameMsFamily = crypto.randomUUID()
    const sameTs = new Date(now - 10_000)

    // Family 1: active-row precedence (anomalous newer revoked row + older still-active row -> must stay active).
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        sessionId: activeFamily,
        tokenHash: hashRefreshToken('active-row-1'),
        sessionStartedAt: new Date(now - 30_000),
        lastUsedAt: new Date(now - 20_000),
        expiresAt: new Date(now + 86_400_000),
        absoluteExpiresAt: new Date(now + 10 * 86_400_000),
        deviceLabel: 'Chrome · macOS',
        ipHint: '203.0.113.*',
        revoked: false,
      },
    })
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        sessionId: activeFamily,
        tokenHash: hashRefreshToken('revoked-newer-anomaly'),
        sessionStartedAt: new Date(now - 30_000),
        lastUsedAt: new Date(now - 5_000),
        expiresAt: new Date(now + 86_400_000),
        absoluteExpiresAt: new Date(now + 10 * 86_400_000),
        deviceLabel: 'Chrome · macOS',
        ipHint: '203.0.113.*',
        revoked: true,
        revokedAt: new Date(now - 4_000),
        revokeReason: 'refresh_rotation',
      },
    })

    // Family 2: rotated once (refresh_rotation), then revoked by refresh_replay -> must expose refresh_replay, never refresh_rotation.
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        sessionId: revokedFamily,
        tokenHash: hashRefreshToken('revoked-family-old'),
        sessionStartedAt: new Date(now - 60_000),
        lastUsedAt: new Date(now - 50_000),
        expiresAt: new Date(now + 86_400_000),
        deviceLabel: 'Safari · iOS',
        ipHint: 'IPv6 地址',
        revoked: true,
        revokedAt: new Date(now - 45_000),
        revokeReason: 'refresh_replay',
      },
    })
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        sessionId: revokedFamily,
        tokenHash: hashRefreshToken('revoked-family-rotated'),
        sessionStartedAt: new Date(now - 60_000),
        lastUsedAt: new Date(now - 40_000),
        expiresAt: new Date(now + 86_400_000),
        deviceLabel: 'Safari · iOS',
        ipHint: 'IPv6 地址',
        revoked: true,
        revokedAt: new Date(now - 46_000),
        revokeReason: 'refresh_rotation',
      },
    })

    // Family 3: same-millisecond rotation tie-break by id DESC.
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        sessionId: sameMsFamily,
        tokenHash: hashRefreshToken('same-ms-1'),
        createdAt: sameTs,
        sessionStartedAt: new Date(now - 90_000),
        lastUsedAt: sameTs,
        expiresAt: new Date(now + 86_400_000),
        deviceLabel: 'Firefox · Linux',
        ipHint: '198.51.100.*',
        revoked: true,
        revokedAt: sameTs,
        revokeReason: 'refresh_rotation',
      },
    })
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        sessionId: sameMsFamily,
        tokenHash: hashRefreshToken('same-ms-2'),
        createdAt: sameTs,
        sessionStartedAt: new Date(now - 90_000),
        lastUsedAt: sameTs,
        expiresAt: new Date(now + 86_400_000),
        deviceLabel: 'Edge · Windows',
        ipHint: '203.0.113.*',
        revoked: false,
      },
    })

    // Legacy admin row (absoluteExpiresAt = null, sessionStartedAt > 7 days ago -> expired).
    await prisma.refreshToken.create({
      data: {
        userId: legacyAdmin.id,
        tokenHash: hashRefreshToken('legacy-admin-old'),
        sessionStartedAt: new Date(now - 8 * 86_400_000),
        lastUsedAt: new Date(now - 86_400_000),
        expiresAt: new Date(now + 86_400_000),
        absoluteExpiresAt: null,
        deviceLabel: 'Chrome · Linux',
        ipHint: '203.0.113.*',
        revoked: false,
      },
    })

    // Paginate user sessions with pageSize=2 across 3 families.
    const page1 = await api
      .get(`/api/admin/users/${user.id}/sessions?pageSize=2`)
      .set(authHeader(sup.accessToken))
      .expect(200)
    expect(page1.body.items).toHaveLength(2)
    expect(page1.body.pageInfo.hasNextPage).toBe(true)

    const page2 = await api
      .get(`/api/admin/users/${user.id}/sessions?pageSize=2&cursor=${encodeURIComponent(page1.body.pageInfo.nextCursor)}`)
      .set(authHeader(sup.accessToken))
      .expect(200)
    expect(page2.body.items).toHaveLength(1)
    expect(page2.body.pageInfo.hasNextPage).toBe(false)

    const all = [...page1.body.items, ...page2.body.items]
    expect(all.map((s) => s.id)).toEqual([activeFamily, revokedFamily, sameMsFamily])

    const f1 = all[0]
    expect(f1.status).toBe('active')
    expect(f1.deviceLabel).toBe('Chrome · macOS')
    expect(f1.deviceName).toBe('Chrome · macOS')
    expect(f1.ipHint).toBe('203.0.113.*')
    expect(f1.revokeReason).toBeNull()

    const f2 = all[1]
    expect(f2.status).toBe('revoked')
    expect(f2.revokeReason).toBe('refresh_replay')
    expect(f2.ipHint).toBe('IPv6 地址')

    const f3 = all[2]
    expect(f3.status).toBe('active')
    expect(f3.deviceLabel).toBe('Edge · Windows')
    expect(f3.revokeReason).toBeNull()

    // Legacy admin > 7d session reports expired.
    const legacyAdminSessions = await api
      .get(`/api/admin/users/${legacyAdmin.id}/sessions`)
      .set(authHeader(sup.accessToken))
      .expect(200)
    expect(legacyAdminSessions.body.items[0].status).toBe('expired')
  })

  it('projects whitelisted security-event fields safely and degrades gracefully on malformed historical detailSafe', async () => {
    const sup = await createSuperAdmin('net-sec-super@test.local')
    const { user } = await createTestUser('net-sec-user@test.local', 'User#Pass-2026')
    const sid = crypto.randomUUID()

    await prisma.securityEvent.create({
      data: {
        userId: user.id,
        type: 'session_replay_detected',
        sessionId: sid,
        ipHash: 'should-never-appear-in-response',
        deviceHint: 'Chrome · Windows',
        detailSafe: { action: 'revoke_all_user_sessions', revokedCount: 3 },
      },
    })
    await prisma.securityEvent.create({
      data: {
        userId: user.id,
        type: 'mfa_recovery_used',
        ipHash: 'secret-hmac',
        deviceHint: '<script>dirty-legacy-ua</script>',
        detailSafe: { remainingRecoveryCodes: 7, leakedKey: 'never-expose' },
      },
    })

    const res = await api
      .get(`/api/admin/users/${user.id}/security-events`)
      .set(authHeader(sup.accessToken))
      .expect(200)

    expect(res.body.items).toHaveLength(2)
    const rawJson = JSON.stringify(res.body)
    expect(rawJson).not.toContain('should-never-appear-in-response')
    expect(rawJson).not.toContain('secret-hmac')
    expect(rawJson).not.toContain('remainingRecoveryCodes')
    expect(rawJson).not.toContain('leakedKey')
    expect(rawJson).not.toContain('<script>')

    const replay = res.body.items.find((e: { type: string }) => e.type === 'session_replay_detected')
    expect(replay).toMatchObject({
      sessionId: sid,
      deviceHint: 'Chrome · Windows',
      action: 'revoke_all_user_sessions',
      revokedCount: 3,
      reason: null,
      method: null,
    })

    const mfaUsed = res.body.items.find((e: { type: string }) => e.type === 'mfa_recovery_used')
    expect(mfaUsed).toMatchObject({
      deviceHint: null,
      reason: null,
      action: null,
      revokedCount: null,
      method: null,
    })
  })

  it('enforces permission matrix, cross-user 404 isolation, no-store headers, and fail-closed AdminLog auditing', async () => {
    enableTestNetworkCapture()
    const sup = await createSuperAdmin('net-matrix-super@test.local')
    const opReadOnly = await createOperator(sup.user.id, 'net-op-read@test.local', ['users.read'])
    const opAudit = await createOperator(sup.user.id, 'net-op-audit@test.local', ['users.read', 'audit.details.read'])
    const opNetOnly = await createOperator(sup.user.id, 'net-op-net@test.local', ['users.network.read'])
    const opSessionNet = await createOperator(sup.user.id, 'net-op-sess@test.local', ['users.read', 'users.network.read'])
    const opEventNet = await createOperator(sup.user.id, 'net-op-event@test.local', [
      'users.read',
      'audit.details.read',
      'users.network.read',
    ])

    const { user: userA, password: passA } = await createTestUser('net-target-a@test.local', 'UserA#Pass-2026')
    const { user: userB } = await createTestUser('net-target-b@test.local', 'UserB#Pass-2026')

    const loginRes = await api
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0')
      .send({ email: userA.email, password: passA })
      .expect(200)
    const sessionId = sidOf(loginRes.body.accessToken)
    const oldCookie = refreshCookieOf(loginRes)
    await api.post('/api/auth/refresh').set('Cookie', oldCookie).expect(200)
    // Trigger a replay security event so userA has a snapshotted security event too.
    await api.post('/api/auth/refresh').set('Cookie', oldCookie).set('User-Agent', 'ReplayClient/1.0').expect(401)
    const event = await prisma.securityEvent.findFirstOrThrow({
      where: { userId: userA.id, type: 'session_replay_detected' },
      orderBy: { id: 'desc' },
    })

    const sessionPath = `/api/admin/users/${userA.id}/sessions/${sessionId}/network`
    const eventPath = `/api/admin/users/${userA.id}/security-events/${event.id}/network`

    // Unauthenticated (401) and non-admin (403) denials must still emit non-cacheable headers.
    const unauthSession = await api.get(sessionPath).expect(401)
    expect(unauthSession.headers['cache-control']).toBe('private, no-store')
    expect(unauthSession.headers['pragma']).toBe('no-cache')
    const unauthEvent = await api.get(eventPath).expect(401)
    expect(unauthEvent.headers['cache-control']).toBe('private, no-store')
    expect(unauthEvent.headers['pragma']).toBe('no-cache')

    const userLogin = await loginAs(userA.email, passA)
    const nonAdminRes = await api.get(sessionPath).set(authHeader(userLogin.accessToken)).expect(403)
    expect(nonAdminRes.headers['cache-control']).toBe('private, no-store')
    expect(nonAdminRes.headers['pragma']).toBe('no-cache')

    // Permission denials -> 403 PERMISSION_DENIED with no-store headers and no audit row written.
    for (const token of [opReadOnly.accessToken, opAudit.accessToken, opNetOnly.accessToken]) {
      const sRes = await api.get(sessionPath).set(authHeader(token)).expect(403)
      expect(sRes.body.error.code).toBe('PERMISSION_DENIED')
      expect(sRes.headers['cache-control']).toBe('private, no-store')
      expect(sRes.headers['pragma']).toBe('no-cache')
      const eRes = await api.get(eventPath).set(authHeader(token)).expect(403)
      expect(eRes.body.error.code).toBe('PERMISSION_DENIED')
      expect(eRes.headers['cache-control']).toBe('private, no-store')
      expect(eRes.headers['pragma']).toBe('no-cache')
    }

    // Invalid params -> 400 with no-store headers.
    const badParamRes = await api
      .get(`/api/admin/users/${userA.id}/sessions/not-a-uuid/network`)
      .set(authHeader(sup.accessToken))
      .expect(400)
    expect(badParamRes.headers['cache-control']).toBe('private, no-store')
    expect(badParamRes.headers['pragma']).toBe('no-cache')

    // Malformed JSON request bodies (body-parser 400) -> still emit no-store headers.
    for (const p of [sessionPath, eventPath]) {
      const badJsonRes = await api
        .get(p)
        .set('Content-Type', 'application/json')
        .send('{malformed-json')
        .expect(400)
      expect(badJsonRes.body.error.code).toBe('INVALID_JSON')
      expect(badJsonRes.headers['cache-control']).toBe('private, no-store')
      expect(badJsonRes.headers['pragma']).toBe('no-cache')
    }

    // Global API rate-limit rejection (429) -> still emits no-store headers, even
    // when dynamic path segments contain malformed URI percent-encoding (%ZZ).
    const malformedSessionPath = `/api/admin/users/%ZZ/sessions/${sessionId}/network`
    const malformedEventPath = `/api/admin/users/${userA.id}/security-events/%ZZ/network`
    const originalRateLimitMax = config.apiRateLimitMax
    try {
      ;(config as { apiRateLimitMax: number }).apiRateLimitMax = 1
      for (const p of [sessionPath, eventPath, malformedSessionPath, malformedEventPath]) {
        let rateLimitedRes = await api.get(p).set(authHeader(sup.accessToken))
        if (rateLimitedRes.status !== 429) {
          rateLimitedRes = await api.get(p).set(authHeader(sup.accessToken))
        }
        expect(rateLimitedRes.status, p).toBe(429)
        expect(rateLimitedRes.body.error.code, p).toBe('RATE_LIMITED')
        expect(rateLimitedRes.headers['cache-control'], p).toBe('private, no-store')
        expect(rateLimitedRes.headers['pragma'], p).toBe('no-cache')
      }
    } finally {
      ;(config as { apiRateLimitMax: number }).apiRateLimitMax = originalRateLimitMax
    }

    // Even outside rate-limit exhaustion, malformed percent-encoding still goes
    // through auth and emits non-cacheable headers on every outcome.
    for (const p of [malformedSessionPath, malformedEventPath]) {
      const unauthMalformed = await api.get(p).expect(401)
      expect(unauthMalformed.headers['cache-control'], p).toBe('private, no-store')
      expect(unauthMalformed.headers['pragma'], p).toBe('no-cache')

      const authMalformed = await api.get(p).set(authHeader(sup.accessToken))
      expect(authMalformed.status, p).toBeGreaterThanOrEqual(400)
      expect(authMalformed.headers['cache-control'], p).toBe('private, no-store')
      expect(authMalformed.headers['pragma'], p).toBe('no-cache')
    }

    // Absolute-form HTTP/1.1 request targets (e.g. `GET http://review.invalid/api/...?view=1`)
    // MUST also receive non-cacheable headers on early 401 and 429 rejections (R4-3).
    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      const sendRawAbsoluteGet = (
        targetUrl: string,
        headers: Record<string, string> = {},
      ) =>
        new Promise<{ statusCode: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
          const req = http.request(
            {
              host: '127.0.0.1',
              port,
              method: 'GET',
              path: targetUrl,
              headers: { Host: 'review.invalid', Connection: 'close', ...headers },
            },
            (res) => {
              res.resume()
              res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, headers: res.headers }))
            },
          )
          req.on('error', reject)
          req.end()
        })

      const absTargets = [
        `http://review.invalid${sessionPath}?view=1`,
        `http://review.invalid${eventPath}?view=1`,
        `http://review.invalid${malformedSessionPath}?view=1`,
        `http://review.invalid${malformedEventPath}?view=1`,
      ]
      for (const target of absTargets) {
        const res401 = await sendRawAbsoluteGet(target)
        expect(res401.statusCode, target).toBe(401)
        expect(res401.headers['cache-control'], target).toBe('private, no-store')
        expect(res401.headers['pragma'], target).toBe('no-cache')
      }

      ;(config as { apiRateLimitMax: number }).apiRateLimitMax = 1
      try {
        for (const target of absTargets) {
          let res429 = await sendRawAbsoluteGet(target, authHeader(sup.accessToken))
          if (res429.statusCode !== 429) {
            res429 = await sendRawAbsoluteGet(target, authHeader(sup.accessToken))
          }
          expect(res429.statusCode, target).toBe(429)
          expect(res429.headers['cache-control'], target).toBe('private, no-store')
          expect(res429.headers['pragma'], target).toBe('no-cache')
        }
      } finally {
        ;(config as { apiRateLimitMax: number }).apiRateLimitMax = originalRateLimitMax
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    // opSessionNet: allowed on session network, forbidden on security-event network (lacks audit.details.read).
    const allowedSession = await api.get(sessionPath).set(authHeader(opSessionNet.accessToken)).expect(200)
    expect(allowedSession.headers['cache-control']).toBe('private, no-store')
    expect(allowedSession.headers['pragma']).toBe('no-cache')
    expect(allowedSession.body.availability).toBe('available')
    expect(allowedSession.body.login.userAgent).toContain('Chrome/131.0.0.0')
    await api.get(eventPath).set(authHeader(opSessionNet.accessToken)).expect(403)

    // opEventNet & super: allowed on both.
    const allowedEvent = await api.get(eventPath).set(authHeader(opEventNet.accessToken)).expect(200)
    expect(allowedEvent.headers['cache-control']).toBe('private, no-store')
    expect(allowedEvent.headers['pragma']).toBe('no-cache')
    expect(allowedEvent.body.availability).toBe('available')
    expect(allowedEvent.body.network.userAgent).toBe('ReplayClient/1.0')

    await api.get(sessionPath).set(authHeader(sup.accessToken)).expect(200)
    await api.get(eventPath).set(authHeader(sup.accessToken)).expect(200)

    // Cross-user isolation: requesting userA's sessionId / eventId under userB returns 404 and writes NO audit row.
    const auditBefore404 = await prisma.adminLog.count({
      where: { actionCode: { in: ['user.session.network.viewed', 'user.security_event.network.viewed'] } },
    })
    const notFoundSession = await api
      .get(`/api/admin/users/${userB.id}/sessions/${sessionId}/network`)
      .set(authHeader(sup.accessToken))
      .expect(404)
    expect(notFoundSession.headers['cache-control']).toBe('private, no-store')
    expect(notFoundSession.headers['pragma']).toBe('no-cache')
    const notFoundEvent = await api
      .get(`/api/admin/users/${userB.id}/security-events/${event.id}/network`)
      .set(authHeader(sup.accessToken))
      .expect(404)
    expect(notFoundEvent.headers['cache-control']).toBe('private, no-store')
    expect(notFoundEvent.headers['pragma']).toBe('no-cache')
    expect(
      await prisma.adminLog.count({
        where: { actionCode: { in: ['user.session.network.viewed', 'user.security_event.network.viewed'] } },
      }),
    ).toBe(auditBefore404)

    // Audit records exist, contain safe metadata only, and NEVER contain raw IP or UA.
    const logs = await prisma.adminLog.findMany({
      where: {
        targetType: 'user',
        targetId: userA.id,
        actionCode: { in: ['user.session.network.viewed', 'user.security_event.network.viewed'] },
      },
      orderBy: { id: 'desc' },
    })
    expect(logs.length).toBeGreaterThanOrEqual(4)
    for (const log of logs) {
      expect(log.detail ?? '').not.toContain('Chrome/131.0.0.0')
      expect(log.detail ?? '').not.toContain('ReplayClient/1.0')
      expect(log.detail ?? '').not.toContain('127.0.0.1')
    }

    // Verify /api/admin/audit/:id returns safe structured detail for network-viewed audit rows.
    const auditDetailRes = await api
      .get(`/api/admin/audit/${logs[0].id}`)
      .set(authHeader(sup.accessToken))
      .expect(200)
    expect(auditDetailRes.body.detailAvailability).toBe('available')
    expect(['session', 'security_event']).toContain(auditDetailRes.body.detailSafe.source)

    // Fail-closed audit: if AdminLog creation throws inside the transaction, ZERO plaintext may be returned!
    const origTransaction = prisma.$transaction.bind(prisma)
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (fn: any, opts?: any) => {
      return origTransaction(async (tx: any) => {
        tx.adminLog = {
          ...tx.adminLog,
          create: vi.fn().mockRejectedValue(new Error('simulated audit write failure')),
        }
        return fn(tx)
      }, opts)
    })
    const auditFailRes = await api.get(sessionPath).set(authHeader(sup.accessToken)).expect(500)
    expect(auditFailRes.headers['cache-control']).toBe('private, no-store')
    expect(auditFailRes.headers['pragma']).toBe('no-cache')
    expect(JSON.stringify(auditFailRes.body)).not.toContain('Chrome/131.0.0.0')
    expect(JSON.stringify(auditFailRes.body)).not.toContain('127.0.0.1')

    // Tampering one row in a 2-row session snapshot pair must fail closed for the whole group (no partial plaintext)
    // while still recording the mandatory viewing audit row with count=0.
    const loginSnap = await prisma.authNetworkSnapshot.findFirstOrThrow({
      where: { userId: userA.id, sessionId, source: 'session_login' },
    })
    const tamperedTag = Buffer.from(loginSnap.authTag)
    tamperedTag[0] ^= 0xff
    await prisma.authNetworkSnapshot.update({
      where: { id: loginSnap.id },
      data: { authTag: new Uint8Array(tamperedTag) },
    })
    const auditBeforeTamper = await prisma.adminLog.count({
      where: { actionCode: 'user.session.network.viewed', targetId: userA.id },
    })
    const tamperedRes = await api.get(sessionPath).set(authHeader(sup.accessToken)).expect(200)
    expect(tamperedRes.body).toEqual({
      sessionId,
      login: null,
      latest: null,
      availability: 'unavailable',
    })
    expect(
      await prisma.adminLog.count({
        where: { actionCode: 'user.session.network.viewed', targetId: userA.id },
      }),
    ).toBe(auditBeforeTamper + 1)

    // Restore original authTag before testing advancing-clock expiration and missing key version.
    await prisma.authNetworkSnapshot.update({
      where: { id: loginSnap.id },
      data: { authTag: new Uint8Array(loginSnap.authTag) },
    })
    const latestSnap = await prisma.authNetworkSnapshot.findFirstOrThrow({
      where: { userId: userA.id, sessionId, source: 'session_latest' },
    })
    const queryBeforeMs = Math.min(loginSnap.expiresAt.getTime(), latestSnap.expiresAt.getTime()) - 10
    const decryptAfterMs = Math.max(loginSnap.expiresAt.getTime(), latestSnap.expiresAt.getTime()) + 10
    let sessionNowCalls = 0
    const expiredSessionMidTx = await getAdminUserSessionNetwork(
      sup.user.id,
      userA.id,
      sessionId,
      () => new Date(sessionNowCalls++ === 0 ? queryBeforeMs : decryptAfterMs),
    )
    expect(expiredSessionMidTx).toEqual({
      sessionId,
      login: null,
      latest: null,
      availability: 'unavailable',
    })

    const eventSnap = await prisma.authNetworkSnapshot.findUniqueOrThrow({
      where: { securityEventId: event.id },
    })
    let eventNowCalls = 0
    const expiredEventMidTx = await getAdminUserSecurityEventNetwork(
      sup.user.id,
      userA.id,
      event.id,
      () => new Date(eventNowCalls++ === 0 ? eventSnap.expiresAt.getTime() - 10 : eventSnap.expiresAt.getTime() + 10),
    )
    expect(expiredEventMidTx).toEqual({
      eventId: event.id,
      network: null,
      availability: 'unavailable',
    })

    // Missing decryption key version returns unavailable cleanly without leaking ciphertext or error details.
    setAuthNetworkRuntimeConfigForTests({
      enabled: true,
      activeKeyVersion: 2,
      keysByVersion: new Map([[2, Buffer.alloc(32, 0x77)]]),
      retentionDays: 30,
      trustedEdgeGeoEnabled: false,
    })
    const undecryptable = await api.get(sessionPath).set(authHeader(sup.accessToken)).expect(200)
    expect(undecryptable.body).toEqual({
      sessionId,
      login: null,
      latest: null,
      availability: 'unavailable',
    })
  })

  it('redacts dirty legacy ipHint and non-allowlisted revokeReason in admin session summaries for users.read operators', async () => {
    const sup = await createSuperAdmin('net-dirty-super@test.local')
    const opReadOnly = await createOperator(sup.user.id, 'net-dirty-op@test.local', ['users.read'])
    const { user } = await createTestUser('net-dirty-user@test.local', 'Dirty#Pass-2026')
    const now = Date.now()
    const dirtyRawIpv4Family = crypto.randomUUID()
    const dirtyPrivateMaskFamily = crypto.randomUUID()
    const dirtyReasonShadowFamily = crypto.randomUUID()

    await prisma.refreshToken.createMany({
      data: [
        {
          userId: user.id,
          sessionId: dirtyRawIpv4Family,
          tokenHash: hashRefreshToken('dirty-raw-ipv4'),
          sessionStartedAt: new Date(now - 30_000),
          lastUsedAt: new Date(now - 20_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Arbitrary Raw UA / SecretToken=123',
          ipHint: '203.0.113.50',
          revoked: true,
          revokedAt: new Date(now - 10_000),
          revokeReason: 'freeform_secret_note',
        },
        {
          userId: user.id,
          sessionId: dirtyPrivateMaskFamily,
          tokenHash: hashRefreshToken('dirty-private-mask'),
          sessionStartedAt: new Date(now - 25_000),
          lastUsedAt: new Date(now - 15_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Chrome · Windows',
          ipHint: '192.168.1.*',
          revoked: false,
        },
        // Family with an older valid terminal `logout` row and a newer dirty non-allowlisted row plus rotated latest row:
        // dirty text must never leak AND must never shadow the real allowlisted `logout` reason.
        {
          userId: user.id,
          sessionId: dirtyReasonShadowFamily,
          tokenHash: hashRefreshToken('dirty-shadow-1'),
          sessionStartedAt: new Date(now - 20_000),
          lastUsedAt: new Date(now - 12_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Firefox · Linux',
          ipHint: '198.51.100.*',
          revoked: true,
          revokedAt: new Date(now - 11_000),
          revokeReason: 'logout',
        },
        {
          userId: user.id,
          sessionId: dirtyReasonShadowFamily,
          tokenHash: hashRefreshToken('dirty-shadow-2'),
          sessionStartedAt: new Date(now - 20_000),
          lastUsedAt: new Date(now - 10_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Firefox · Linux',
          ipHint: '198.51.100.*',
          revoked: true,
          revokedAt: new Date(now - 9_000),
          revokeReason: 'untrusted_freeform_reason',
        },
        {
          userId: user.id,
          sessionId: dirtyReasonShadowFamily,
          tokenHash: hashRefreshToken('dirty-shadow-3'),
          sessionStartedAt: new Date(now - 20_000),
          lastUsedAt: new Date(now - 8_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Firefox · Linux',
          ipHint: '198.51.100.*',
          revoked: true,
          revokedAt: new Date(now - 7_000),
          revokeReason: 'refresh_rotation',
        },
      ],
    })

    const res = await api
      .get(`/api/admin/users/${user.id}/sessions`)
      .set(authHeader(opReadOnly.accessToken))
      .expect(200)

    const byId = new Map<string, Record<string, unknown>>(
      (res.body.items as Array<Record<string, unknown>>).map((row) => [String(row.id), row]),
    )
    const f1 = byId.get(dirtyRawIpv4Family)!
    expect(f1.ipHint).toBe('未知 IP')
    expect(f1.deviceLabel).toBe('浏览器会话')
    expect(f1.revokeReason).toBeNull()
    expect(JSON.stringify(f1)).not.toContain('203.0.113.50')
    expect(JSON.stringify(f1)).not.toContain('SecretToken')
    expect(JSON.stringify(f1)).not.toContain('freeform_secret_note')

    const f2 = byId.get(dirtyPrivateMaskFamily)!
    expect(f2.ipHint).toBe('未知 IP')

    const f3 = byId.get(dirtyReasonShadowFamily)!
    expect(f3.ipHint).toBe('198.51.100.*')
    expect(f3.revokeReason).toBe('logout')
  })

  it('normalizes historical dirty ipHint and deviceLabel on user GET /api/auth/sessions while preserving its 6-field contract', async () => {
    const { user, password } = await createTestUser('user-dirty-sessions@test.local', 'UserDirty#2026')
    const login = await loginAs(user.email, password)
    const now = Date.now()
    const dirtyRawIpv4Session = crypto.randomUUID()
    const dirtyRawIpv6AndUaSession = crypto.randomUUID()
    const dirtyPrivateMaskSession = crypto.randomUUID()

    await prisma.refreshToken.createMany({
      data: [
        {
          userId: user.id,
          sessionId: dirtyRawIpv4Session,
          tokenHash: hashRefreshToken('user-dirty-raw-ipv4'),
          sessionStartedAt: new Date(now - 30_000),
          lastUsedAt: new Date(now - 20_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'SecretFreeformClient/9.9 (internal-build)',
          ipHint: '203.0.113.99',
          revoked: false,
        },
        {
          userId: user.id,
          sessionId: dirtyRawIpv6AndUaSession,
          tokenHash: hashRefreshToken('user-dirty-raw-ipv6'),
          sessionStartedAt: new Date(now - 25_000),
          lastUsedAt: new Date(now - 15_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          ipHint: '2001:db8:abcd::99',
          revoked: false,
        },
        {
          userId: user.id,
          sessionId: dirtyPrivateMaskSession,
          tokenHash: hashRefreshToken('user-dirty-private-mask'),
          sessionStartedAt: new Date(now - 20_000),
          lastUsedAt: new Date(now - 10_000),
          expiresAt: new Date(now + 86_400_000),
          deviceLabel: 'Chrome · macOS',
          ipHint: '10.0.0.*',
          revoked: false,
        },
      ],
    })

    const res = await api
      .get('/api/auth/sessions')
      .set(authHeader(login.accessToken))
      .expect(200)

    const sessions = res.body.items as Array<Record<string, unknown>>
    for (const s of sessions) {
      expect(Object.keys(s).sort()).toEqual([
        'current',
        'deviceLabel',
        'ipHint',
        'lastUsedAt',
        'sessionId',
        'sessionStartedAt',
      ])
    }

    const byId = new Map(sessions.map((s) => [String(s.sessionId), s]))
    expect(byId.get(dirtyRawIpv4Session)?.ipHint).toBe('未知 IP')
    expect(byId.get(dirtyRawIpv4Session)?.deviceLabel).toBe('浏览器会话')
    expect(byId.get(dirtyRawIpv6AndUaSession)?.ipHint).toBe('未知 IP')
    expect(byId.get(dirtyRawIpv6AndUaSession)?.deviceLabel).toBe('Chrome · Windows')
    expect(byId.get(dirtyPrivateMaskSession)?.ipHint).toBe('未知 IP')
    expect(byId.get(dirtyPrivateMaskSession)?.deviceLabel).toBe('Chrome · macOS')

    const serialized = JSON.stringify(res.body)
    expect(serialized).not.toContain('203.0.113.99')
    expect(serialized).not.toContain('2001:db8:abcd::99')
    expect(serialized).not.toContain('10.0.0.*')
    expect(serialized).not.toContain('SecretFreeformClient')
    expect(serialized).not.toContain('AppleWebKit/537.36')
  })
})

describe('OpenAPI dual-spec parity, raw Ajv validation, and permission contract sync', () => {
  it('keeps governance-v1/openapi.json, monexus-api-openapi.json, permissions.json, fixtures, and user /api/auth/sessions in strict sync', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..')
    const govSpec = JSON.parse(readFileSync(path.join(repoRoot, 'docs/api/governance-v1/openapi.json'), 'utf8'))
    const fullSpec = JSON.parse(readFileSync(path.join(repoRoot, 'docs/superpowers/specs/monexus-api-openapi.json'), 'utf8'))
    const permsFile = JSON.parse(readFileSync(path.join(repoRoot, 'docs/api/governance-v1/permissions.json'), 'utf8'))

    expect(permsFile.permissions).toEqual([...PERMISSIONS])
    expect(permsFile.permissions).toContain('users.network.read')

    const sharedSchemas = [
      'GVSession',
      'GVSessionPage',
      'GVSecurityEvent',
      'GVSecurityEventPage',
      'GVAuditSafe',
      'GVNetworkSnapshot',
      'GVSessionNetworkDetail',
      'GVSecurityEventNetworkDetail',
    ]
    for (const schemaName of sharedSchemas) {
      expect(fullSpec.components.schemas[schemaName], schemaName).toEqual(govSpec.components.schemas[schemaName])
    }

    for (const permSchema of ['GVCapabilities', 'GVAuthorization', 'GVAuthorizationInput']) {
      const govEnum = govSpec.components.schemas[permSchema].properties.permissions.items.enum as string[]
      const fullEnum = fullSpec.components.schemas[permSchema].properties.permissions.items.enum as string[]
      expect(govEnum).toEqual([...PERMISSIONS])
      expect(fullEnum).toContain('users.network.read')
      // Document exact known pre-existing baseline gap (support.read / support.handle) so no new drift can hide.
      const missingInFull = govEnum.filter((p) => !fullEnum.includes(p)).sort()
      expect(missingInFull).toEqual(['support.handle', 'support.read'])
      const extraInFull = fullEnum.filter((p) => !govEnum.includes(p))
      expect(extraInFull).toEqual([])
    }

    const networkPaths = [
      '/api/admin/users/{id}/sessions/{sessionId}/network',
      '/api/admin/users/{id}/security-events/{eventId}/network',
    ]
    for (const p of networkPaths) {
      expect(govSpec.paths[p], p).toBeDefined()
      expect(fullSpec.paths[p], p).toEqual(govSpec.paths[p])
    }

    // Resolve the REAL user-facing /api/auth/sessions response schema via $ref (fail if missing).
    const sessions200Ref: string | undefined =
      fullSpec.paths['/api/auth/sessions']?.get?.responses?.['200']?.content?.['application/json']?.schema?.$ref
    expect(sessions200Ref).toBe('#/components/schemas/SessionListResponse')
    const sessionListSchema = fullSpec.components.schemas.SessionListResponse
    const itemRef: string | undefined = sessionListSchema?.properties?.items?.items?.$ref
    expect(itemRef).toBe('#/components/schemas/ActiveSessionSummary')
    const userSessionSchema = fullSpec.components.schemas.ActiveSessionSummary
    expect(userSessionSchema?.properties).toBeDefined()
    expect(Object.keys(userSessionSchema.properties).sort()).toEqual([
      'current',
      'deviceLabel',
      'ipHint',
      'lastUsedAt',
      'sessionId',
      'sessionStartedAt',
    ])

    // Compile the RAW published OpenAPI specs directly in Ajv (NO `nullable()` rewrite)
    // and validate all 3 published fixtures, partial/null payloads, and negative cases.
    const sessionDetailFixture = JSON.parse(
      readFileSync(path.join(repoRoot, 'docs/api/governance-v1/session-network-detail.json'), 'utf8'),
    ).response
    const sessionUnavailableFixture = JSON.parse(
      readFileSync(path.join(repoRoot, 'docs/api/governance-v1/session-network-unavailable.json'), 'utf8'),
    ).response
    const eventDetailFixture = JSON.parse(
      readFileSync(path.join(repoRoot, 'docs/api/governance-v1/security-event-network-detail.json'), 'utf8'),
    ).response
    const partialSessionPayload = {
      sessionId: sessionDetailFixture.sessionId,
      login: null,
      latest: {
        ...sessionDetailFixture.latest,
        ip: null,
        ipVersion: null,
        ipv6Prefix56: null,
        geoSource: null,
      },
      availability: 'partial',
    }

    for (const [label, rawSpec] of [
      ['governance-v1', govSpec],
      ['monexus-api', fullSpec],
    ] as const) {
      const ajv = new Ajv({ strict: false })
      ajv.addFormat(
        'date-time',
        (v: string) =>
          /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)),
      )
      ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      ajv.addSchema({ ...rawSpec, $id: label })

      const validateSessionNet = ajv.compile({ $ref: `${label}#/components/schemas/GVSessionNetworkDetail` })
      const validateEventNet = ajv.compile({ $ref: `${label}#/components/schemas/GVSecurityEventNetworkDetail` })
      const validateSecEvent = ajv.compile({ $ref: `${label}#/components/schemas/GVSecurityEvent` })

      expect(validateSessionNet(sessionDetailFixture), `${label}: detail ${JSON.stringify(validateSessionNet.errors)}`).toBe(true)
      expect(validateSessionNet(sessionUnavailableFixture), `${label}: unavail ${JSON.stringify(validateSessionNet.errors)}`).toBe(true)
      expect(validateSessionNet(partialSessionPayload), `${label}: partial ${JSON.stringify(validateSessionNet.errors)}`).toBe(true)
      expect(validateSessionNet({ ...sessionUnavailableFixture, login: {} }), `${label}: empty object rejected`).toBe(false)
      expect(validateEventNet(eventDetailFixture), `${label}: event ${JSON.stringify(validateEventNet.errors)}`).toBe(true)
      expect(
        validateEventNet({ eventId: 901, network: null, availability: 'unavailable' }),
        `${label}: event unavail ${JSON.stringify(validateEventNet.errors)}`,
      ).toBe(true)
      expect(
        validateSecEvent({
          id: 1,
          type: 'session_replay_detected',
          sessionId: null,
          deviceHint: null,
          createdAt: '2026-12-13T00:00:00.000Z',
          reason: null,
          action: 'revoke_all_user_sessions',
          revokedCount: 2,
          method: null,
        }),
        `${label}: sec event null method ${JSON.stringify(validateSecEvent.errors)}`,
      ).toBe(true)
    }
  })
})
