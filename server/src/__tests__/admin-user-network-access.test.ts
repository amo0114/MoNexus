import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import jwt from 'jsonwebtoken'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resetAuthNetworkRuntimeConfigForTests,
  setAuthNetworkRuntimeConfigForTests,
} from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { hashRefreshToken } from '../modules/auth/sessionIssuance.js'
import { PERMISSIONS, setAuthorization } from '../modules/adminAuthorization/service.js'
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

    // Permission denials -> 403 PERMISSION_DENIED with no-store headers and no audit row written.
    for (const token of [opReadOnly.accessToken, opAudit.accessToken, opNetOnly.accessToken]) {
      const sRes = await api.get(sessionPath).set(authHeader(token)).expect(403)
      expect(sRes.body.error.code).toBe('PERMISSION_DENIED')
      const eRes = await api.get(eventPath).set(authHeader(token)).expect(403)
      expect(eRes.body.error.code).toBe('PERMISSION_DENIED')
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
    await api
      .get(`/api/admin/users/${userB.id}/sessions/${sessionId}/network`)
      .set(authHeader(sup.accessToken))
      .expect(404)
    await api
      .get(`/api/admin/users/${userB.id}/security-events/${event.id}/network`)
      .set(authHeader(sup.accessToken))
      .expect(404)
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
    expect(JSON.stringify(auditFailRes.body)).not.toContain('Chrome/131.0.0.0')
    expect(JSON.stringify(auditFailRes.body)).not.toContain('127.0.0.1')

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
})

describe('OpenAPI dual-spec parity and permission contract sync', () => {
  it('keeps governance-v1/openapi.json, monexus-api-openapi.json, permissions.json, and user /api/auth/sessions in strict sync', () => {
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
      expect(govSpec.components.schemas[permSchema].properties.permissions.items.enum).toEqual([...PERMISSIONS])
      expect(fullSpec.components.schemas[permSchema].properties.permissions.items.enum).toContain('users.network.read')
    }

    const networkPaths = [
      '/api/admin/users/{id}/sessions/{sessionId}/network',
      '/api/admin/users/{id}/security-events/{eventId}/network',
    ]
    for (const p of networkPaths) {
      expect(govSpec.paths[p], p).toBeDefined()
      expect(fullSpec.paths[p], p).toEqual(govSpec.paths[p])
    }

    // User-facing /api/auth/sessions schema remains strictly minimized (6 fields only).
    const userSessionSchema = fullSpec.components.schemas.AuthSessionSummary ?? fullSpec.components.schemas.SessionSummary
    if (userSessionSchema?.properties) {
      expect(Object.keys(userSessionSchema.properties).sort()).toEqual([
        'current',
        'deviceLabel',
        'ipHint',
        'lastUsedAt',
        'sessionId',
        'sessionStartedAt',
      ])
    }
  })
})
