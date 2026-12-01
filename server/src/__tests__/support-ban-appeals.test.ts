import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { CaptureMailer } from '../lib/mailer/capture.js'
import { __setMailerForTesting } from '../lib/mailer/index.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { createBan, releaseBan } from '../modules/accountGovernance/service.js'
import { setAuthorization } from '../modules/adminAuthorization/service.js'
import { api, authHeader, createTestUser, loginAs } from './helpers.js'

let mailer: CaptureMailer
let seq = 0
const key = () => `appeal-test-${++seq}`

beforeEach(() => {
  __setDeliveryStorageForTesting(new DeliveryMemoryStorage())
  mailer = new CaptureMailer()
  __setMailerForTesting(mailer)
})
afterEach(() => {
  __setDeliveryStorageForTesting(null)
  __setMailerForTesting(null)
})

async function adminSession(email = 'appeal-admin@test.local') {
  const { user } = await createTestUser(email, 'admin123', 'admin')
  return { user, h: authHeader((await loginAs(email, 'admin123')).accessToken) }
}

async function bannedUser(admin: { user: { id: number } }, email: string) {
  const { user } = await createTestUser(email, 'pass123')
  await createBan(admin.user.id, user.id, key(), { reasonCode: 'fraud', reason: '内部：疑似刷单', expiresAt: null })
  const ban = await prisma.accountBan.findFirstOrThrow({ where: { userId: user.id, releasedAt: null } })
  return { user, ban }
}

const login = (email: string, password = 'pass123') => api.post('/api/auth/login').send({ email, password })

async function appealToken(email: string) {
  const res = await login(email).expect(400)
  return res.body.error.details.appealToken as string
}

const appeal = (token: string, path = '') => ({
  get: () => api.get(`/api/ban-appeal${path}`).set('X-Ban-Appeal-Token', token),
  post: (fields: Record<string, string> = {}, idem = key()) => {
    const req = api.post(`/api/ban-appeal${path}`).set('X-Ban-Appeal-Token', token).set('Idempotency-Key', idem)
    for (const [k, v] of Object.entries(fields)) req.field(k, v)
    return req
  },
})

describe('ban appeals: token issuance and scope', () => {
  it('issues a scoped token only after the password is proven, and replaces older tokens', async () => {
    const admin = await adminSession()
    const { user } = await bannedUser(admin, 'appeal-login@test.local')

    const wrong = await login(user.email, 'wrong-password').expect(401)
    expect(wrong.body.error.details).toBeUndefined()

    const first = await login(user.email).expect(400)
    expect(first.body.error).toMatchObject({ code: 'ACCOUNT_BANNED', message: '账号已被封禁' })
    expect(first.body.error.details.appealToken).toMatch(/^[0-9a-f]{64}$/)
    expect(first.headers['set-cookie'] ?? []).toHaveLength(0)
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0)
    expect(await prisma.banAppealToken.count({ where: { tokenHash: first.body.error.details.appealToken } })).toBe(0)

    const second = await appealToken(user.email)
    await appeal(first.body.error.details.appealToken).get().expect(401)
    await appeal(second).get().expect(200)

    // The appeal token is not a session credential anywhere else.
    await api.get('/api/support/tickets').set('X-Ban-Appeal-Token', second).expect(401)
    await api.get('/api/orders').set(authHeader(second)).expect(401)
  })

  it('keeps legacy status-only bans on the old response without a token', async () => {
    const { user } = await createTestUser('appeal-legacy@test.local', 'pass123')
    await prisma.user.update({ where: { id: user.id }, data: { status: '已封禁' } })
    const res = await login(user.email).expect(400)
    expect(res.body.error).toMatchObject({ code: 'ACCOUNT_BANNED', details: { appealToken: null } })
  })
})

describe('ban appeals: one appeal per ban', () => {
  it('shows only the reason category, allows one appeal per ban, and caps supplements', async () => {
    const admin = await adminSession()
    const { user, ban } = await bannedUser(admin, 'appeal-once@test.local')
    const token = await appealToken(user.email)

    const overview = await appeal(token).get().expect(200)
    expect(overview.body).toMatchObject({ ban: { id: ban.id, reasonCode: 'fraud', expiresAt: null }, appeal: null })
    expect(JSON.stringify(overview.body)).not.toContain('内部')

    const results = await Promise.all([appeal(token).post({ body: '我没有刷单' }), appeal(token).post({ body: '我没有刷单' })])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    const ticket = await prisma.supportTicket.findFirstOrThrow({ where: { accountBanId: ban.id } })
    expect(ticket).toMatchObject({ category: 'ban_appeal', requesterRole: 'user', status: 'open' })

    for (let i = 0; i < 5; i++) await appeal(token, '/messages').post({ body: `补充 ${i}` }).expect(200)
    await appeal(token, '/messages').post({ body: '第六条' }).expect(409)

    // The ordinary submit path never accepts the appeal category.
    await prisma.accountBan.update({ where: { id: ban.id }, data: { releasedAt: new Date(), releaseReason: 'test' } })
    await prisma.user.update({ where: { id: user.id }, data: { status: 'active' } })
    const h = authHeader((await loginAs(user.email, 'pass123')).accessToken)
    await api.post('/api/support/tickets').set(h).set('Idempotency-Key', key())
      .field('category', 'ban_appeal').field('subject', '再申诉').field('body', 'x').expect(400)
  })

  it('pins every token request to the current ban, and a new ban can be appealed again', async () => {
    const admin = await adminSession()
    const { user, ban } = await bannedUser(admin, 'appeal-again@test.local')
    const token = await appealToken(user.email)
    await appeal(token).post({ body: '第一次申诉' }).expect(201)
    await appeal(token, '/withdraw').post().expect(200)
    await appeal(token).post({ body: '撤回后再交' }).expect(409)

    await releaseBan(admin.user.id, user.id, ban.id, key(), { expectedVersion: 0, reason: '复核解封' })
    const stale = await appeal(token).get().expect(409)
    expect(stale.body.error.code).toBe('BAN_NOT_EFFECTIVE')

    await createBan(admin.user.id, user.id, key(), { reasonCode: 'abuse', reason: '再次违规', expiresAt: null })
    // The old token was issued for the released ban and must not carry over to the new one.
    expect((await appeal(token).get().expect(409)).body.error.code).toBe('BAN_NOT_EFFECTIVE')
    const fresh = await appealToken(user.email)
    expect((await appeal(fresh).get().expect(200)).body.appeal).toBeNull()
    await appeal(fresh).post({ body: '新的申诉' }).expect(201)
    expect(await prisma.supportTicket.count({ where: { category: 'ban_appeal', requesterUserId: user.id } })).toBe(2)
  })
})

describe('ban appeals: admin outcome', () => {
  it('requires an outcome matching the ban, makes it final, and mails without content', async () => {
    const superAdmin = await adminSession()
    const { user: agent } = await createTestUser('appeal-agent@test.local', 'pass123', 'admin')
    await setAuthorization(superAdmin.user.id, agent.id, 'grant-appeal-agent', {
      tier: 'operator', expectedVersion: 0, permissions: ['support.read', 'support.handle'], reason: '客服',
    })
    const agentH = authHeader((await loginAs(agent.email, 'pass123')).accessToken)
    const { user, ban } = await bannedUser(superAdmin, 'appeal-outcome@test.local')
    const token = await appealToken(user.email)
    const { ticketNo } = (await appeal(token).post({ body: '请复核' }).expect(201)).body
    const url = `/api/admin/support-tickets/${ticketNo}`

    const detail = await api.get(url).set(agentH).expect(200)
    expect(detail.body.ban).toMatchObject({ id: ban.id, reason: '内部：疑似刷单', creator: { id: superAdmin.user.id } })

    await api.post(`${url}/messages`).set(agentH).set('Idempotency-Key', key()).field('body', '内部复核中的回复正文').expect(200)
    expect(mailer.sent).toHaveLength(1)
    expect(mailer.sent[0]).toMatchObject({ to: user.email })
    expect(mailer.sent[0].text).toContain(ticketNo)
    expect(mailer.sent[0].text).not.toContain('回复正文')

    const resolve = (body: object) => api.post(`${url}/resolve`).set(agentH).set('Idempotency-Key', key()).send(body)
    await resolve({}).expect(400)
    expect((await resolve({ appealOutcome: 'released' }).expect(409)).body.error.code).toBe('STATE_CONFLICT')
    const resolved = await resolve({ appealOutcome: 'upheld' }).expect(200)
    expect(resolved.body).toMatchObject({ status: 'resolved', appealOutcome: 'upheld' })
    expect(mailer.sent).toHaveLength(2)

    await appeal(token, '/messages').post({ body: '我不服' }).expect(409)
    await appeal(token, '/withdraw').post().expect(409)
    const seen = await appeal(token).get().expect(200)
    expect(seen.body.appeal.messages.at(-1).body).toContain('维持原处罚')

  })

  it('accepts released only after the ban was lifted and keeps the reply when mail fails', async () => {
    const admin = await adminSession()
    const { user, ban } = await bannedUser(admin, 'appeal-released@test.local')
    const token = await appealToken(user.email)
    const { ticketNo } = (await appeal(token).post({ body: '请复核' }).expect(201)).body
    const url = `/api/admin/support-tickets/${ticketNo}`

    __setMailerForTesting({ send: async () => { throw Object.assign(new Error('smtp down'), { code: 'ETIMEDOUT' }) } })
    await api.post(`${url}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '已收到').expect(200)
    expect(await prisma.supportTicketMessage.count({ where: { body: '已收到' } })).toBe(1)

    // Racing a release against an "upheld" resolve: either order is a valid history
    // (upheld first, then a later release), but never an error or a torn state.
    const [, upheld] = await Promise.all([
      releaseBan(admin.user.id, user.id, ban.id, key(), { expectedVersion: 0, reason: '误封' }),
      api.post(`${url}/resolve`).set(admin.h).set('Idempotency-Key', key()).send({ appealOutcome: 'upheld' }),
    ])
    expect([200, 409]).toContain(upheld.status)
    if (upheld.status === 409) {
      expect((await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })).status).toBe('waiting_requester')
      const done = await api.post(`${url}/resolve`).set(admin.h).set('Idempotency-Key', key()).send({ appealOutcome: 'released' }).expect(200)
      expect(done.body.appealOutcome).toBe('released')
    }
  })
})
