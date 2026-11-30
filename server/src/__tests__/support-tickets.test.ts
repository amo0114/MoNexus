import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../config/index.js'
import { cleanupUnreferencedObjects } from '../lib/fileCleanup.js'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { setAuthorization } from '../modules/adminAuthorization/service.js'
import { closeStaleResolvedTickets } from '../modules/support/autoCloseCron.js'
import { replyAsRequester } from '../modules/support/tickets.js'
import { api, authHeader, createTestMerchant, createTestProduct, createTestUser, loginAs } from './helpers.js'

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000' +
    '000d4944415478da63606060600000000500017aa85750' +
    '0000000049454e44ae426082',
  'hex',
)

let storage: DeliveryMemoryStorage
const notificationEnabled = config.notification.enabled
let seq = 0
const key = () => `support-test-${++seq}`

beforeEach(() => {
  storage = new DeliveryMemoryStorage()
  __setDeliveryStorageForTesting(storage)
})
afterEach(() => {
  __setDeliveryStorageForTesting(null)
  config.notification.enabled = notificationEnabled
})

async function userSession(email: string) {
  const { user } = await createTestUser(email, 'pass123')
  const login = await loginAs(email, 'pass123')
  return { user, h: authHeader(login.accessToken) }
}

async function adminSession(email = 'support-admin@test.local') {
  const { user } = await createTestUser(email, 'admin123', 'admin')
  const login = await loginAs(email, 'admin123')
  return { user, h: authHeader(login.accessToken) }
}

function submit(h: Record<string, string>, fields: Record<string, string | number>, idem = key()) {
  const req = api.post('/api/support/tickets').set(h).set('Idempotency-Key', idem)
  for (const [k, v] of Object.entries(fields)) req.field(k, String(v))
  return req
}

const basic = { category: 'account', subject: '无法修改昵称', body: '保存时一直提示失败' }

describe('support tickets: submission', () => {
  it('creates a ticket, replays by key, and rejects foreign orders, roles and categories', async () => {
    const buyer = await userSession('support-buyer@test.local')
    const other = await userSession('support-other@test.local')
    const product = await createTestProduct()
    const foreign = await prisma.order.create({ data: { userId: other.user.id, productId: product.id, price: 10, status: 'closed' } })
    const own = await prisma.order.create({ data: { userId: buyer.user.id, productId: product.id, price: 10, status: 'closed' } })

    const created = await submit(buyer.h, { ...basic, category: 'order', orderId: own.id }, 'same-key').expect(201)
    expect(created.body).toMatchObject({ status: 'open', category: 'order', order: { id: own.id } })
    expect(created.body.ticketNo).toMatch(/^MNTK\d{8}-/)
    expect(created.body.messages).toHaveLength(1)

    const replay = await submit(buyer.h, { ...basic, category: 'order', orderId: own.id }, 'same-key').expect(201)
    expect(replay.body.ticketNo).toBe(created.body.ticketNo)
    await submit(buyer.h, { ...basic, subject: '另一件事' }, 'same-key').expect(409)
    expect(await prisma.supportTicket.count()).toBe(1)

    await submit(buyer.h, { ...basic, category: 'order', orderId: foreign.id }).expect(404)
    await submit(buyer.h, { ...basic, requesterRole: 'merchant', category: 'settlement' }).expect(403)
    await submit(buyer.h, { ...basic, category: 'settlement' }).expect(400)
    await api.post('/api/support/tickets').set(buyer.h).field('category', 'account').field('subject', 'x').field('body', 'y').expect(400)
    expect(await prisma.supportTicket.count()).toBe(1)
  })

  it('lets a merchant file as merchant only for its own orders', async () => {
    const { merchant, user } = await createTestMerchant('support-merchant@test.local', 'merchant123', { status: 'suspended', role: 'merchant' })
    const h = authHeader((await loginAs(user.email, 'merchant123')).accessToken)
    const product = await createTestProduct('商家商品', 100, 5, undefined, merchant.id)
    const buyer = await createTestUser('support-merchant-buyer@test.local')
    const order = await prisma.order.create({ data: { userId: buyer.user.id, productId: product.id, price: 10, status: 'closed', merchantId: merchant.id } })
    const res = await submit(h, { requesterRole: 'merchant', category: 'merchant_account', subject: '申请恢复店铺', body: '已整改', orderId: order.id }).expect(201)
    expect(res.body.requesterRole).toBe('merchant')
    expect((await prisma.supportTicket.findFirstOrThrow()).merchantId).toBe(merchant.id)
  })

  it('caps open tickets at five even under concurrent submission', async () => {
    const buyer = await userSession('support-cap@test.local')
    const results = await Promise.all(Array.from({ length: 7 }, () => submit(buyer.h, basic)))
    expect(results.filter((r) => r.status === 201)).toHaveLength(5)
    expect(results.filter((r) => r.status === 409)).toHaveLength(2)
    expect(await prisma.supportTicket.count({ where: { status: { not: 'closed' } } })).toBe(5)
  })
})

describe('support tickets: lifecycle and visibility', () => {
  it('runs reply, internal note, resolve, reopen and confirm with owner-only access', async () => {
    const buyer = await userSession('support-life@test.local')
    const stranger = await userSession('support-stranger@test.local')
    const admin = await adminSession()
    const { ticketNo } = (await submit(buyer.h, basic).expect(201)).body
    const adminUrl = `/api/admin/support-tickets/${ticketNo}`

    await api.post(`${adminUrl}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '请提供截图').expect(200)
    const note = await api.post(`${adminUrl}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '疑似缓存问题').field('internal', 'true').expect(200)
    expect(note.body.status).toBe('waiting_requester')
    expect(note.body.firstRespondedAt).not.toBeNull()

    const mine = (await api.get(`/api/support/tickets/${ticketNo}`).set(buyer.h).expect(200)).body
    expect(mine.messages.map((m: { body: string }) => m.body)).toEqual(['保存时一直提示失败', '请提供截图'])
    expect(mine.messages[1].author).toBe('platform')
    expect(JSON.stringify(mine)).not.toContain(admin.user.email)
    await api.get(`/api/support/tickets/${ticketNo}`).set(stranger.h).expect(404)

    await api.post(`${adminUrl}/resolve`).set(admin.h).set('Idempotency-Key', key()).send({}).expect(200)
    await api.post(`${adminUrl}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '再补充').expect(409)

    const reopened = await api.post(`/api/support/tickets/${ticketNo}/messages`).set(buyer.h).set('Idempotency-Key', key()).field('body', '还是不行').expect(200)
    expect(reopened.body).toMatchObject({ status: 'open', resolvedAt: null })

    await api.post(`/api/support/tickets/${ticketNo}/confirm`).set(buyer.h).expect(409)
    await api.post(`${adminUrl}/resolve`).set(admin.h).set('Idempotency-Key', key()).send({ note: '已修复' }).expect(200)
    const closed = await api.post(`/api/support/tickets/${ticketNo}/confirm`).set(buyer.h).expect(200)
    expect(closed.body).toMatchObject({ status: 'closed', closeReason: 'requester_confirmed' })
    await api.post(`/api/support/tickets/${ticketNo}/messages`).set(buyer.h).set('Idempotency-Key', key()).field('body', '再问').expect(409)

    const audit = await prisma.adminLog.findMany({ where: { targetType: 'support_ticket' } })
    expect(audit.map((a) => a.actionCode).sort()).toEqual([
      'support.ticket.noted', 'support.ticket.replied', 'support.ticket.resolved', 'support.ticket.resolved',
    ])
  })

  it('replays requester messages by key and refuses a reused key with different content', async () => {
    const buyer = await userSession('support-replay@test.local')
    const { ticketNo } = (await submit(buyer.h, basic).expect(201)).body
    await replyAsRequester(buyer.user.id, ticketNo, '补充一', [], 'msg-key')
    await replyAsRequester(buyer.user.id, ticketNo, '补充一', [], 'msg-key')
    await expect(replyAsRequester(buyer.user.id, ticketNo, '补充二', [], 'msg-key')).rejects.toMatchObject({ status: 409 })
    expect(await prisma.supportTicketMessage.count({ where: { body: '补充一' } })).toBe(1)
  })
})

describe('support tickets: admin permissions', () => {
  it('lets a support-only operator work tickets but not orders, and validates assignees', async () => {
    const buyer = await userSession('support-perm-buyer@test.local')
    const superAdmin = await adminSession('support-super@test.local')
    const { user: agent } = await createTestUser('support-agent@test.local', 'pass123', 'admin')
    const { user: reader } = await createTestUser('support-reader@test.local', 'pass123', 'admin')
    await setAuthorization(superAdmin.user.id, agent.id, 'grant-agent', {
      tier: 'operator', expectedVersion: 0, permissions: ['support.read', 'support.handle'], reason: '客服',
    })
    await setAuthorization(superAdmin.user.id, reader.id, 'grant-reader', {
      tier: 'operator', expectedVersion: 0, permissions: ['users.read'], reason: '只读用户',
    })
    const agentH = authHeader((await loginAs(agent.email, 'pass123')).accessToken)
    const readerH = authHeader((await loginAs(reader.email, 'pass123')).accessToken)
    const { ticketNo } = (await submit(buyer.h, basic).expect(201)).body

    const list = await api.get('/api/admin/support-tickets').set(agentH).expect(200)
    expect(list.body.items[0].ticketNo).toBe(ticketNo)
    expect((await api.get('/api/admin/support-tickets/summary').set(agentH).expect(200)).body).toEqual({ unassigned: 1, overdue: 0 })
    await api.get('/api/admin/orders/1').set(agentH).expect(403)
    await api.get('/api/admin/support-tickets').set(readerH).expect(403)

    const url = `/api/admin/support-tickets/${ticketNo}/assign`
    await api.post(url).set(agentH).set('Idempotency-Key', key()).send({ assigneeUserId: reader.id }).expect(409)
    await api.post(url).set(agentH).set('Idempotency-Key', key()).send({ assigneeUserId: agent.id }).expect(200)
    const mine = await api.get('/api/admin/support-tickets?assignee=me').set(agentH).expect(200)
    expect(mine.body.total).toBe(1)
  })
})

describe('support tickets: attachments', () => {
  it('stores validated images privately and hides internal-note attachments from the requester', async () => {
    const buyer = await userSession('support-files@test.local')
    const admin = await adminSession('support-files-admin@test.local')
    await submit(buyer.h, basic)
      .attach('files', Buffer.from('not an image at all'), { filename: 'x.png', contentType: 'image/png' })
      .expect(400)
    expect(await storage.list()).toEqual([])

    const created = await submit(buyer.h, basic)
      .attach('files', TINY_PNG, { filename: 'a.png', contentType: 'image/png' })
      .expect(201)
    const { ticketNo } = created.body
    const [publicFile] = created.body.messages[0].attachments
    const fetched = await api.get(`/api/support/tickets/${ticketNo}/attachments/${publicFile.id}`).set(buyer.h).expect(200)
    expect(fetched.headers['content-type']).toBe('image/png')
    expect((await storage.list())[0].key).toMatch(/^support-attachments\//)

    const note = await api.post(`/api/admin/support-tickets/${ticketNo}/messages`).set(admin.h).set('Idempotency-Key', key())
      .field('body', '内部截图').field('internal', 'true')
      .attach('files', TINY_PNG, { filename: 'b.png', contentType: 'image/png' })
      .expect(200)
    const internalFile = note.body.messages.find((m: { visibility: string }) => m.visibility === 'internal').attachments[0]
    await api.get(`/api/support/tickets/${ticketNo}/attachments/${internalFile.id}`).set(buyer.h).expect(404)
    await api.get(`/api/admin/support-tickets/${ticketNo}/attachments/${internalFile.id}`).set(admin.h).expect(200)

    await storage.putObjectAt('support-attachments/00000000-0000-4000-8000-000000000000.png', TINY_PNG)
    await cleanupUnreferencedObjects(new Date(Date.now() + 30 * 24 * 3600_000))
    const keys = (await storage.list()).map((o) => o.key)
    expect(keys).toHaveLength(2)
    expect(keys).not.toContain('support-attachments/00000000-0000-4000-8000-000000000000.png')
  })
})

describe('support tickets: notifications and auto close', () => {
  it('notifies the requester and assignee but never broadcasts new tickets', async () => {
    config.notification.enabled = true
    const buyer = await userSession('support-notify@test.local')
    const admin = await adminSession('support-notify-admin@test.local')
    const { ticketNo } = (await submit(buyer.h, basic).expect(201)).body
    expect(await prisma.notification.count()).toBe(0)

    const base = `/api/admin/support-tickets/${ticketNo}`
    await api.post(`${base}/assign`).set(admin.h).set('Idempotency-Key', key()).send({ assigneeUserId: admin.user.id }).expect(200)
    await api.post(`${base}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '已收到').expect(200)
    await api.post(`/api/support/tickets/${ticketNo}/messages`).set(buyer.h).set('Idempotency-Key', key()).field('body', '谢谢').expect(200)

    const rows = await prisma.notification.findMany({ orderBy: { id: 'asc' } })
    expect(rows.map((r) => [r.recipientUserId, r.eventType])).toEqual([
      [buyer.user.id, 'support.replied_requester'],
      [admin.user.id, 'support.requester_replied_admin'],
    ])
    expect(rows[0]).toMatchObject({ category: 'support', deeplink: `/support/${ticketNo}` })
    expect(rows.map((r) => r.body).join()).not.toContain('谢谢')

    config.notification.enabled = false
    await api.post(`${base}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '再回复').expect(200)
    expect(await prisma.notification.count()).toBe(2)
  })

  it('closes stale resolved tickets once and never after a requester reply', async () => {
    const buyer = await userSession('support-auto@test.local')
    const admin = await adminSession('support-auto-admin@test.local')
    const stale = (await submit(buyer.h, basic).expect(201)).body.ticketNo
    const answered = (await submit(buyer.h, { ...basic, subject: '第二个' }).expect(201)).body.ticketNo
    for (const t of [stale, answered])
      await api.post(`/api/admin/support-tickets/${t}/resolve`).set(admin.h).set('Idempotency-Key', key()).send({}).expect(200)
    await prisma.supportTicket.updateMany({ data: { resolvedAt: new Date(Date.now() - 4 * 24 * 3600_000) } })

    await Promise.all([
      closeStaleResolvedTickets(),
      replyAsRequester(buyer.user.id, answered, '还有问题', [], 'auto-race').catch((err) => err),
    ])
    const rows = await prisma.supportTicket.findMany({ orderBy: { id: 'asc' } })
    expect(rows[0]).toMatchObject({ status: 'closed', closeReason: 'auto_after_resolved' })
    const raced = rows[1]
    const replied = await prisma.supportTicketMessage.count({ where: { ticketId: raced.id, body: '还有问题' } })
    expect(raced.status === 'open' ? replied : 1 - replied).toBe(1)
    expect(await closeStaleResolvedTickets()).toBe(0)
  })
})
