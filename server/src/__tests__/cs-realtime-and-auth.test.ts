import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { Client } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { requireVerifiedEmailStrict } from '../middlewares/auth.js'
import { createBan } from '../modules/accountGovernance/service.js'
import { setAuthorization } from '../modules/adminAuthorization/service.js'
import { decideMerchant } from '../modules/merchantGovernance/lifecycle.js'
import { NotificationDispatcher } from '../modules/notifications/dispatcher.js'
import { NOTIFICATION_REALTIME_CHANNEL, SSE_EVENT_CS_SYNC } from '../modules/notifications/realtime/constants.js'
import { NotificationRealtimeHub } from '../modules/notifications/realtime/hub.js'
import { NotificationRealtimeListener } from '../modules/notifications/realtime/listener.js'
import {
  buildNotificationEnvelope,
  parsePgPayload,
  serializeCsSync,
  serializeCsSyncPgPayload,
} from '../modules/notifications/realtime/protocol.js'
import { getRealtimeEnvelope, getUnreadCount, listNotifications } from '../modules/notifications/service.js'
import { removeStaff } from '../modules/support/merchantMembers.js'
import { api, authHeader, createTestMerchant, createTestUser, loginAs } from './helpers.js'

const origRealtimeEnabled = config.notificationRealtime.enabled

afterEach(() => {
  config.notificationRealtime.enabled = origRealtimeEnabled
})

function runMiddleware(
  mw: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
  userId?: number,
) {
  return new Promise<unknown>((resolve) => {
    const req = (userId ? { user: { userId, email: 'u@test.local', role: 'user' } } : {}) as Request
    const res = {} as Response
    void mw(req, res, (err?: unknown) => resolve(err ?? null))
  })
}

async function openPgListener() {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  const received: string[] = []
  client.on('notification', (msg) => {
    if (msg.payload) received.push(msg.payload)
  })
  await client.query(`LISTEN ${NOTIFICATION_REALTIME_CHANNEL}`)
  return {
    received,
    async waitFor(predicate: (payloads: string[]) => boolean, timeoutMs = 2000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        if (predicate(received)) return
        await new Promise((r) => setTimeout(r, 25))
      }
    },
    close: () => client.end(),
  }
}

describe('Task 2.1 requireVerifiedEmailStrict', () => {
  it('blocks unverified users even when emailVerificationRequiredForValue=0 and preserves ban precedence', async () => {
    await prisma.systemConfig.upsert({
      where: { key: 'emailVerificationRequiredForValue' },
      create: { key: 'emailVerificationRequiredForValue', value: 0 },
      update: { value: 0 },
    })

    const { user: admin } = await createTestUser('strict-admin@test.local', 'pass1234', 'admin')
    const { user: unverified } = await createTestUser('strict-unverified@test.local', 'pass1234', 'user')
    const { user: verified } = await createTestUser('strict-verified@test.local', 'pass1234', 'user')
    await prisma.user.update({ where: { id: verified.id }, data: { emailVerified: new Date() } })

    const errUnverified = await runMiddleware(requireVerifiedEmailStrict, unverified.id)
    expect(errUnverified).toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' })

    const errVerified = await runMiddleware(requireVerifiedEmailStrict, verified.id)
    expect(errVerified).toBeNull()

    // Ban precedence: banned + unverified must return FORBIDDEN (banned), not EMAIL_VERIFICATION_REQUIRED.
    await createBan(admin.id, unverified.id, `ban-${randomUUID()}`, {
      reasonCode: 'abuse',
      reason: 'test ban precedence',
      expiresAt: null,
    })
    const errBanned = await runMiddleware(requireVerifiedEmailStrict, unverified.id)
    expect(errBanned).toMatchObject({ status: 403, code: 'FORBIDDEN' })
  })
})

describe('Task 2.2 support SSE protocol, redacted projection, revocation filtering & active cs.sync (E1/E5)', () => {
  it('validates support category, strict cs_sync PG payload, zero-body SSE frame, and direct hub routing', async () => {
    const supportEnv = buildNotificationEnvelope({
      id: 42,
      eventType: 'support.merchant_replied_requester',
      category: 'support',
      title: '客服消息更新',
      body: '你有一条新的客服消息或状态更新，请打开客服页面查看。',
      level: 'info',
      deeplink: '/support',
      relatedOrderId: null,
      createdAt: new Date('2026-12-19T00:00:00.000Z'),
    })
    expect(supportEnv?.notification.category).toBe('support')

    const pgRaw = serializeCsSyncPgPayload(77, 'buyer')
    expect(parsePgPayload(pgRaw)).toEqual({ v: 1, kind: 'cs_sync', recipientUserId: 77, scope: 'buyer' })
    expect(parsePgPayload('{"v":1,"kind":"cs_sync","recipientUserId":77,"scope":"buyer","extra":1}')).toBeNull()
    expect(parsePgPayload('{"v":1,"kind":"cs_sync","recipientUserId":77,"scope":"unknown"}')).toBeNull()

    const sseFrame = serializeCsSync('merchant')
    expect(sseFrame).toBe(`event: ${SSE_EVENT_CS_SYNC}\ndata: {"v":1,"scope":"merchant"}\n\n`)
    expect(sseFrame).not.toContain('id:')

    // Listener routes cs_sync directly to hub without invoking getEnvelope.
    const hub = new NotificationRealtimeHub({
      heartbeatMs: 25_000,
      maxConnections: 10,
      maxConnectionsPerUser: 5,
      maxConnectionsPerIp: 5,
      maxBufferBytes: 65_536,
    })
    const chunks: string[] = []
    const fakeRes = {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      write: (chunk: string) => {
        chunks.push(chunk)
        return true
      },
      end: vi.fn(),
      destroy: vi.fn(),
    } as unknown as Response
    hub.registerAndReady(fakeRes, 77, '127.0.0.1')

    let onNotif: ((msg: { payload?: string }) => void) | null = null
    const getEnvelope = vi.fn()
    const listener = new NotificationRealtimeListener({
      connectionString: 'postgres://unused',
      hub,
      getEnvelope,
      reportOutcome: vi.fn(),
      onReady: vi.fn(),
      onUnavailable: vi.fn(),
      createClient: () => ({
        connect: async () => undefined,
        query: async () => undefined,
        end: async () => undefined,
        on(event, fn) {
          if (event === 'notification') onNotif = fn as (msg: { payload?: string }) => void
          return this
        },
        removeAllListeners() {
          return this
        },
      }),
    })
    await listener.connect()
    onNotif!({ payload: serializeCsSyncPgPayload(77, 'buyer') })
    expect(getEnvelope).not.toHaveBeenCalled()
    expect(chunks.some((c) => c === `event: cs.sync\ndata: {"v":1,"scope":"buyer"}\n\n`)).toBe(true)
    await listener.stop()
  })

  it('enforces redacted SSE envelope, pre-broadcast revocation drop, list/archive filtering, suspended positive case, and active cs.sync signals', async () => {
    config.notificationRealtime.enabled = true
    await prisma.systemConfig.upsert({
      where: { key: 'notificationEnabled' },
      create: { key: 'notificationEnabled', value: 1 },
      update: { value: 1 },
    })

    const { user: superAdmin } = await createTestUser('cs-rt-super@test.local', 'pass1234', 'admin')
    const { user: operator } = await createTestUser('cs-rt-op@test.local', 'pass1234', 'admin')
    await prisma.adminAuthorization.update({ where: { userId: operator.id }, data: { tier: 'operator' } })
    await prisma.adminPermissionGrant.create({
      data: { userId: operator.id, permissionCode: 'support.read', grantedBy: superAdmin.id, reason: 'test' },
    })

    const { user: owner, merchant } = await createTestMerchant('cs-rt-owner@test.local', 'pass1234', {
      role: 'merchant',
      status: 'active',
      name: '实时测试店铺',
    })
    const { user: staff } = await createTestUser('cs-rt-staff@test.local', 'pass1234', 'user')
    const { user: buyer } = await createTestUser('cs-rt-buyer@test.local', 'pass1234', 'user')
    const staffRow = await prisma.merchantStaff.create({
      data: { merchantId: merchant.id, userId: staff.id, invitedByUserId: owner.id },
    })
    const liveTicket = await prisma.supportTicket.create({
      data: {
        ticketNo: 'MNTK20261219-SECRET000001',
        channel: 'merchant',
        merchantId: merchant.id,
        requesterUserId: buyer.id,
        requesterRole: 'user',
        category: 'delivery',
        subject: '实时通知测试会话',
        status: 'open',
        receptionStatus: 'unclaimed',
        firstResponseDueAt: new Date(Date.now() + 86400_000),
        lastActivityAt: new Date(),
        requestKey: `rt-tk-${randomUUID()}`,
        requestHash: 'a'.repeat(64),
      },
    })

    // Emit merchant & admin support notifications directly in tx.
    await prisma.$transaction(async (tx) => {
      await NotificationDispatcher.emitSupport(
        {
          type: 'support.conversation_created_merchant',
          recipientUserId: staff.id,
          recipientRole: 'merchant',
          ticket: { id: liveTicket.id, ticketNo: liveTicket.ticketNo, category: 'delivery', orderId: 777, merchantId: merchant.id },
          messageId: 1001,
        },
        tx,
      )
      await NotificationDispatcher.emitSupport(
        {
          type: 'support.conversation_created_merchant',
          recipientUserId: owner.id,
          recipientRole: 'merchant',
          ticket: { id: liveTicket.id, ticketNo: liveTicket.ticketNo, category: 'delivery', orderId: 777, merchantId: merchant.id },
          messageId: 1002,
        },
        tx,
      )
      await NotificationDispatcher.emitSupport(
        {
          type: 'support.requester_replied_admin',
          recipientUserId: operator.id,
          recipientRole: 'admin',
          ticket: { id: liveTicket.id, ticketNo: liveTicket.ticketNo, category: 'delivery', orderId: 777, merchantId: merchant.id },
          messageId: 1003,
        },
        tx,
      )
    })

    const staffNotif = await prisma.notification.findFirstOrThrow({ where: { recipientUserId: staff.id } })
    const ownerNotif = await prisma.notification.findFirstOrThrow({ where: { recipientUserId: owner.id } })
    const adminNotif = await prisma.notification.findFirstOrThrow({ where: { recipientUserId: operator.id } })

    // 1) Active staff receives strictly redacted SSE envelope (no ticketNo, no orderId, generic deeplink).
    const staffEnv = await getRealtimeEnvelope(staffNotif.id, staff.id)
    expect(staffEnv).not.toBeNull()
    expect(staffEnv!.notification.category).toBe('support')
    expect(staffEnv!.notification.deeplink).toBe('/merchant-support')
    expect(staffEnv!.notification.relatedOrderId).toBeNull()
    expect(JSON.stringify(staffEnv)).not.toContain('MNTK20261219-SECRET000001')
    expect(JSON.stringify(staffEnv)).not.toContain('777')

    // REST ?category=support works for authorized staff.
    const { accessToken: staffToken } = await loginAs('cs-rt-staff@test.local', 'pass1234')
    const restList = await api.get('/api/notifications?category=support').set(authHeader(staffToken)).expect(200)
    expect(restList.body.notifications).toHaveLength(1)

    // 2) E5 positive case: suspending shop (owner unbanned) keeps history.read -> emits cs.sync AND preserves support envelope & inbox!
    const pgListener = await openPgListener()
    try {
      await decideMerchant(superAdmin.id, merchant.id, 'suspend', {
        reasonCode: 'policy_review',
        note: 'suspend positive case',
      }, `suspend-${randomUUID()}`)
      await pgListener.waitFor((items) =>
        items.includes(serializeCsSyncPgPayload(owner.id, 'merchant'))
        && items.includes(serializeCsSyncPgPayload(staff.id, 'merchant')),
      )
      expect(pgListener.received).toContain(serializeCsSyncPgPayload(owner.id, 'merchant'))
      expect(pgListener.received).toContain(serializeCsSyncPgPayload(staff.id, 'merchant'))

      const suspendedOwnerEnv = await getRealtimeEnvelope(ownerNotif.id, owner.id)
      expect(suspendedOwnerEnv).not.toBeNull()
      expect(suspendedOwnerEnv!.notification.deeplink).toBe('/merchant-support')
      expect((await listNotifications(owner.id, { category: 'support' })).notifications).toHaveLength(1)

      // 3) Revoke staff -> active cs.sync pushed + pre-broadcast getRealtimeEnvelope returns null + inbox & archive filter out!
      pgListener.received.length = 0
      await removeStaff(
        {
          userId: owner.id,
          merchantId: merchant.id,
          merchantName: merchant.name,
          ownerUserId: owner.id,
          memberRole: 'owner',
          staffId: null,
          canRead: true,
          canWrite: true,
          canInviteStaff: false,
          canManageTeamPolicy: true,
        },
        staffRow.id,
      )
      await pgListener.waitFor((items) => items.includes(serializeCsSyncPgPayload(staff.id, 'merchant')))
      expect(pgListener.received).toContain(serializeCsSyncPgPayload(staff.id, 'merchant'))

      expect(await getRealtimeEnvelope(staffNotif.id, staff.id)).toBeNull()
      expect((await listNotifications(staff.id, { category: 'support' })).notifications).toHaveLength(0)
      expect((await getUnreadCount(staff.id)).count).toBe(0)
      // Archived view must also hide revoked merchant support notifications!
      await prisma.notification.update({ where: { id: staffNotif.id }, data: { status: 'archived' } })
      expect((await listNotifications(staff.id, { status: 'archived', category: 'support' })).notifications).toHaveLength(0)

      // 4) Admin loses support.read -> active cs.sync(admin) pushed + envelope dropped + inbox filtered!
      pgListener.received.length = 0
      const opAuth = await prisma.adminAuthorization.findUniqueOrThrow({ where: { userId: operator.id } })
      await setAuthorization(superAdmin.id, operator.id, `revoke-op-${randomUUID()}`, {
        tier: 'operator',
        expectedVersion: opAuth.version,
        permissions: ['users.read'],
        reason: 'revoke support.read',
      })
      await pgListener.waitFor((items) => items.includes(serializeCsSyncPgPayload(operator.id, 'admin')))
      expect(pgListener.received).toContain(serializeCsSyncPgPayload(operator.id, 'admin'))
      expect(await getRealtimeEnvelope(adminNotif.id, operator.id)).toBeNull()
      expect((await listNotifications(operator.id, { category: 'support' })).notifications).toHaveLength(0)

      // 5) Ban owner -> active cs.sync(buyer + merchant) pushed + owner envelope dropped!
      pgListener.received.length = 0
      await createBan(superAdmin.id, owner.id, `ban-owner-${randomUUID()}`, {
        reasonCode: 'fraud',
        reason: 'ban owner test',
        expiresAt: null,
      })
      await pgListener.waitFor((items) =>
        items.includes(serializeCsSyncPgPayload(owner.id, 'buyer'))
        && items.includes(serializeCsSyncPgPayload(owner.id, 'merchant')),
      )
      expect(pgListener.received).toContain(serializeCsSyncPgPayload(owner.id, 'buyer'))
      expect(pgListener.received).toContain(serializeCsSyncPgPayload(owner.id, 'merchant'))
      expect(await getRealtimeEnvelope(ownerNotif.id, owner.id)).toBeNull()
    } finally {
      await pgListener.close()
    }

    // 6) SPEC-NOTIFY-RT-001 §8.2 preserved: notificationEnabled=0 -> /api/notifications/stream returns 404.
    await prisma.systemConfig.update({ where: { key: 'notificationEnabled' }, data: { value: 0 } })
    await api.get('/api/notifications/stream').set(authHeader(staffToken)).expect(404)
  })
})
