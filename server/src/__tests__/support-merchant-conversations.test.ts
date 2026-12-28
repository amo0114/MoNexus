import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { __setDeliveryStorageForTesting } from '../lib/storage/delivery.js'
import { DeliveryMemoryStorage } from '../lib/storage/deliveryMemory.js'
import { answerRemedy } from '../modules/orders/disputes.js'
import { transitionOrderStatus } from '../modules/orders/fulfillment.js'
import { appendOrderEventToConversations } from '../modules/orderConversations/events.js'
import { api, authHeader, createTestMerchant, createTestProduct, createTestUser, loginAs } from './helpers.js'

let seq = 0
const key = () => `conv-test-${++seq}`

beforeEach(() => __setDeliveryStorageForTesting(new DeliveryMemoryStorage()))
afterEach(() => __setDeliveryStorageForTesting(null))

async function session(email: string, role: 'user' | 'admin' = 'user') {
  const { user } = await createTestUser(email, 'pass123', role)
  return { user, h: authHeader((await loginAs(email, 'pass123')).accessToken) }
}

/** Admin first (id 1, never status-cached), then shop owner, buyer, and a delivered order. */
async function world() {
  const admin = await session('conv-admin@test.local', 'admin')
  const { user: ownerUser, merchant } = await createTestMerchant('conv-owner@test.local', 'pass123', { status: 'active', name: '星河小店' })
  const owner = { user: ownerUser, h: authHeader((await loginAs(ownerUser.email, 'pass123')).accessToken) }
  const buyer = await session('conv-buyer@test.local')
  const product = await createTestProduct('会话商品', 100, 5, undefined, merchant.id)
  const order = await prisma.order.create({
    data: { userId: buyer.user.id, productId: product.id, merchantId: merchant.id, price: 100, status: 'delivered', orderNo: 'MN20261201-CONV0001' },
  })
  await prisma.deliveryRecord.create({ data: { orderId: order.id, userId: buyer.user.id, productId: product.id, content: 'SECRET-DELIVERY', status: 'delivered', deliveredAt: new Date() } })
  return { admin, owner, merchant, buyer, product, order }
}

function open(h: Record<string, string>, orderId: number, body = '收到的账号无法登录', idem = key()) {
  return api.post('/api/support/conversations').set(h).set('Idempotency-Key', idem)
    .field('orderId', String(orderId)).field('category', 'delivery').field('body', body)
}

const m = (path: string) => `/api/merchant-support${path}`

/** Polls until some session waits on a row lock; same barrier as p6-review-fixes. */
async function waitForOrderLockWaiter(): Promise<string[]> {
  for (let i = 0; i < 250; i++) {
    const rows = await prisma.$queryRaw<{ query: string }[]>`
      SELECT query FROM pg_stat_activity
      WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock'`
    if (rows.length > 0) return rows.map((r) => r.query)
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('barrier: no session queued on a row lock')
}

async function addStaff(owner: { h: Record<string, string> }, email: string) {
  const staff = await session(email)
  const invite = await api.post(m('/staff/invites')).set(owner.h).expect(201)
  await api.post(m('/join')).set(staff.h).send({ token: invite.body.token }).expect(200)
  return staff
}

describe('order conversations: creation', () => {
  it('opens one conversation per order and rejects platform orders, foreign orders and stale orders', async () => {
    const { buyer, order, product } = await world()
    const stranger = await session('conv-stranger@test.local')
    const platformOrder = await prisma.order.create({ data: { userId: buyer.user.id, productId: product.id, price: 10, status: 'delivered' } })

    const results = await Promise.all([open(buyer.h, order.id), open(buyer.h, order.id)])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    const created = results.find((r) => r.status === 201)!.body
    expect(created).toMatchObject({ channel: 'merchant', merchantName: '星河小店', status: 'open' })
    expect(results.find((r) => r.status === 409)!.body.error.details[0]).toEqual({ field: 'ticketNo', message: created.ticketNo })
    expect((await api.get(`/api/support/orders/${order.id}/conversation`).set(buyer.h).expect(200)).body.ticketNo).toBe(created.ticketNo)

    await open(stranger.h, order.id).expect(404)
    await open(buyer.h, platformOrder.id).expect(409)
    const old = await prisma.order.create({ data: { userId: buyer.user.id, productId: product.id, merchantId: order.merchantId, price: 10, status: 'closed' } })
    await prisma.orderStatusEvent.create({ data: { orderId: old.id, actorRole: 'system', fromStatus: 'delivered', toStatus: 'closed', action: 'test', createdAt: new Date(Date.now() - 31 * 86400_000) } })
    await open(buyer.h, old.id).expect(409)
  })
})

describe('order conversations: members, visibility and staff', () => {
  it('lets owner and staff work the conversation with masked buyer data and separated notes', async () => {
    const { admin, owner, buyer, order } = await world()
    const staff = await addStaff(owner, 'conv-staff@test.local')
    const outsider = await createTestMerchant('conv-other@test.local', 'pass123', { status: 'active', name: '别家' })
    const outsiderH = authHeader((await loginAs(outsider.user.email, 'pass123')).accessToken)
    const { ticketNo } = (await open(buyer.h, order.id).expect(201)).body

    const list = await api.get(m('/tickets')).set(staff.h).expect(200)
    expect(list.body.items[0]).toMatchObject({ ticketNo, buyer: { email: 'co***@test.local' } })
    await api.get(m(`/tickets/${ticketNo}`)).set(outsiderH).expect(404)
    await api.get(m('/tickets')).set(buyer.h).expect(403)

    await api.put(m('/duty-status')).set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    await api.post(m(`/tickets/${ticketNo}/claim`)).set(staff.h).expect(200)
    await api.post(m(`/tickets/${ticketNo}/messages`)).set(staff.h).set('Idempotency-Key', key()).field('body', '请重新登录试试').expect(200)
    await api.post(m(`/tickets/${ticketNo}/messages`)).set(owner.h).set('Idempotency-Key', key()).field('body', '店内备注').field('internal', 'true').expect(200)
    await api.post(`/api/admin/support-tickets/${ticketNo}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '平台备注').field('internal', 'true').expect(200)

    const seenByStaff = JSON.stringify((await api.get(m(`/tickets/${ticketNo}`)).set(staff.h).expect(200)).body)
    expect(seenByStaff).toContain('店内备注')
    expect(seenByStaff).not.toContain('平台备注')
    expect(seenByStaff).not.toContain('SECRET-DELIVERY')
    const seenByBuyer = (await api.get(`/api/support/tickets/${ticketNo}`).set(buyer.h).expect(200)).body
    expect(JSON.stringify(seenByBuyer)).not.toContain('备注')
    expect(seenByBuyer.messages.find((x: { body: string }) => x.body === '请重新登录试试').author).toBe('merchant')
    expect(seenByBuyer.status).toBe('waiting_requester')
  })

  it('follows the shop state and removal on every request', async () => {
    const { owner, merchant, buyer, order } = await world()
    const staff = await addStaff(owner, 'conv-staff2@test.local')
    const { ticketNo } = (await open(buyer.h, order.id).expect(201)).body
    await api.post(m(`/tickets/${ticketNo}/assign`)).set(owner.h).send({ assigneeUserId: staff.user.id }).expect(200)

    await prisma.merchant.update({ where: { id: merchant.id }, data: { status: 'suspended' } })
    await api.post(m(`/tickets/${ticketNo}/messages`)).set(staff.h).set('Idempotency-Key', key()).field('body', '停用期间也能回复').expect(200)
    await prisma.merchant.update({ where: { id: merchant.id }, data: { status: 'active' } })

    const staffRow = await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staff.user.id } })
    await api.post(m(`/staff/${staffRow.id}/remove`)).set(owner.h).expect(204)
    await api.get(m('/tickets')).set(staff.h).expect(403)
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })).assigneeUserId).toBeNull()
  })

  it('keeps existing staff working through suspension, retires old invites and requires a fresh link', async () => {
    const { admin, owner, merchant, buyer, order } = await world()
    const staff = await addStaff(owner, 'conv-incumbent@test.local')
    const candidate = await session('conv-candidate@test.local')
    const old = (await api.post(m('/staff/invites')).set(owner.h).expect(201)).body
    const { ticketNo } = (await open(buyer.h, order.id).expect(201)).body
    await api.put(m('/duty-status')).set(staff.h).send({ dutyStatus: 'active' }).expect(200)
    await api.post(m(`/tickets/${ticketNo}/claim`)).set(staff.h).expect(200)
    await api.put(`/api/admin/merchants/${merchant.id}/suspend`).set(admin.h).expect(200)

    const pausedOwner = authHeader((await loginAs(owner.user.email, 'pass123')).accessToken)
    const list = (await api.get(m('/staff')).set(pausedOwner).expect(200)).body
    expect(list).toMatchObject({ canInviteStaff: false, invites: [], staff: [{ user: { id: staff.user.id } }] })
    await api.post(m('/staff/invites')).set(pausedOwner).expect(403)
    await api.post(m('/join')).set(candidate.h).send({ token: old.token }).expect(409)
    await api.post(m(`/tickets/${ticketNo}/messages`)).set(staff.h).set('Idempotency-Key', key())
      .field('body', '继续处理已交付订单').expect(200)

    const current = await prisma.merchant.findUniqueOrThrow({ where: { id: merchant.id } })
    await api.post(`/api/admin/merchants/${merchant.id}/restore`).set(admin.h).set('Idempotency-Key', key())
      .send({ expectedLifecycleVersion: current.lifecycleVersion, applicationVersion: current.currentApplicationVersion, reasonCode: 'restored', note: '恢复营业' })
      .expect(200)
    await api.post(m('/join')).set(candidate.h).send({ token: old.token }).expect(409)
    const oldRecord = await prisma.merchantStaffInvite.findUniqueOrThrow({ where: { id: old.id } })
    expect(oldRecord.revokedAt).toBeInstanceOf(Date)
    expect(oldRecord.usedAt).toBeNull()
    const restoredOwner = authHeader((await loginAs(owner.user.email, 'pass123')).accessToken)
    const fresh = (await api.post(m('/staff/invites')).set(restoredOwner).expect(201)).body
    await api.post(m('/join')).set(candidate.h).send({ token: fresh.token }).expect(200)
  })

  it('retires an outstanding legacy invite when a previously paused shop restores', async () => {
    const { admin, owner, merchant } = await world()
    const candidate = await session('conv-legacy-candidate@test.local')
    const old = (await api.post(m('/staff/invites')).set(owner.h).expect(201)).body
    await api.put(`/api/admin/merchants/${merchant.id}/suspend`).set(admin.h).expect(200)
    // Synthetic pre-change state: status was paused before invite retirement existed.
    await prisma.merchantStaffInvite.update({ where: { id: old.id }, data: { revokedAt: null } })
    const current = await prisma.merchant.findUniqueOrThrow({ where: { id: merchant.id } })
    await api.post(`/api/admin/merchants/${merchant.id}/restore`).set(admin.h).set('Idempotency-Key', key())
      .send({ expectedLifecycleVersion: current.lifecycleVersion, applicationVersion: current.currentApplicationVersion, reasonCode: 'restored', note: '恢复营业' })
      .expect(200)
    await api.post(m('/join')).set(candidate.h).send({ token: old.token }).expect(409)
    expect((await prisma.merchantStaffInvite.findUniqueOrThrow({ where: { id: old.id } })).revokedAt).toBeInstanceOf(Date)
  })

  it('serializes ordinary create/join actions against suspension without leaving a usable link', async () => {
    const { admin, owner, merchant } = await world()
    const candidate = await session('conv-same-time@test.local')
    const old = (await api.post(m('/staff/invites')).set(owner.h).expect(201)).body
    const [suspension, issuance, join] = await Promise.all([
      api.put(`/api/admin/merchants/${merchant.id}/suspend`).set(admin.h),
      api.post(m('/staff/invites')).set(owner.h),
      api.post(m('/join')).set(candidate.h).send({ token: old.token }),
    ])
    expect(suspension.status).toBe(200)
    expect([201, 401, 403]).toContain(issuance.status)
    expect([200, 409]).toContain(join.status)
    expect(await prisma.merchantStaffInvite.count({ where: { merchantId: merchant.id, usedAt: null, revokedAt: null } })).toBe(0)
    expect(await prisma.merchantStaff.count({ where: { merchantId: merchant.id, userId: candidate.user.id } })).toBe(join.status === 200 ? 1 : 0)
  })

  it('makes invites single-use, time-boxed, one shop per person and capped at ten', async () => {
    const { owner, merchant } = await world()
    const joiner = await session('conv-joiner@test.local')
    const invite = (await api.post(m('/staff/invites')).set(owner.h).expect(201)).body
    await api.post(m('/join')).set(joiner.h).send({ token: invite.token }).expect(200)
    const again = await session('conv-again@test.local')
    await api.post(m('/join')).set(again.h).send({ token: invite.token }).expect(409)

    const expired = (await api.post(m('/staff/invites')).set(owner.h).expect(201)).body
    await prisma.merchantStaffInvite.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
    await api.post(m('/join')).set(again.h).send({ token: expired.token }).expect(409)

    const other = await createTestMerchant('conv-shop2@test.local', 'pass123', { status: 'active', name: '二店' })
    const otherH = authHeader((await loginAs(other.user.email, 'pass123')).accessToken)
    const poach = (await api.post(m('/staff/invites')).set(otherH).expect(201)).body
    await api.post(m('/join')).set(joiner.h).send({ token: poach.token }).expect(409)

    for (let i = 0; i < 8; i++) {
      const { user } = await createTestUser(`conv-filler-${i}@test.local`, 'pass123')
      await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: user.id, invitedByUserId: owner.user.id } })
    }
    const late = await Promise.all(['a', 'b'].map((s) => session(`conv-late-${s}@test.local`)))
    const tokens = await Promise.all(late.map(() => api.post(m('/staff/invites')).set(owner.h).expect(201)))
    const joins = await Promise.all(late.map((u, i) => api.post(m('/join')).set(u.h).send({ token: tokens[i].body.token })))
    expect(joins.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await prisma.merchantStaff.count({ where: { merchantId: merchant.id, status: 'active' } })).toBe(10)
  })
})

describe('order conversations: platform involvement and order events', () => {
  it('gates buyer escalation on the first reply and hands closing to the platform', async () => {
    const { admin, owner, buyer, order } = await world()
    const { ticketNo } = (await open(buyer.h, order.id).expect(201)).body
    const adminUrl = `/api/admin/support-tickets/${ticketNo}`

    await api.post(`/api/support/tickets/${ticketNo}/escalate`).set(buyer.h).expect(409)
    await api.post(`${adminUrl}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '尚未介入').expect(409)
    await api.post(`${adminUrl}/priority`).set(admin.h).set('Idempotency-Key', key()).send({ priority: 'high' }).expect(409)
    expect((await api.get('/api/admin/support-tickets').set(admin.h).expect(200)).body.total).toBe(0)

    await api.post(m(`/tickets/${ticketNo}/messages`)).set(owner.h).set('Idempotency-Key', key()).field('body', '已重置').expect(200)
    const escalated = await api.post(`/api/support/tickets/${ticketNo}/escalate`).set(buyer.h).expect(200)
    expect(escalated.body.escalatedAt).not.toBeNull()
    await api.post(m(`/tickets/${ticketNo}/resolve`)).set(owner.h).send({}).expect(409)

    const queue = await api.get('/api/admin/support-tickets?channel=escalated').set(admin.h).expect(200)
    expect(queue.body.items[0].ticketNo).toBe(ticketNo)
    await api.post(`${adminUrl}/messages`).set(admin.h).set('Idempotency-Key', key()).field('body', '平台已介入').expect(200)
    const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
    expect(ticket.platformRespondedAt).not.toBeNull()
    await api.post(`${adminUrl}/resolve`).set(admin.h).set('Idempotency-Key', key()).send({}).expect(200)
  })

  it('appends order events under the order lock and escalates when the dispute goes to the platform', async () => {
    const { owner, buyer, order } = await world()
    const { ticketNo } = (await open(buyer.h, order.id).expect(201)).body
    await prisma.order.update({
      where: { id: order.id },
      data: { status: 'disputed', remedyNote: '补发', remedyProposedAt: new Date(), remedyRespondBy: new Date(Date.now() + 86400_000) },
    })
    await answerRemedy(order.id, buyer.user.id, false)
    let ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
    expect(ticket).toMatchObject({ escalatedByRole: 'system' })
    expect(await prisma.supportTicketMessage.count({ where: { ticketId: ticket.id, eventCode: 'order_dispute_escalated' } })).toBe(1)

    // Conversation writes never lock Order, so racing them with an order transition cannot deadlock.
    await prisma.order.update({ where: { id: order.id }, data: { status: 'delivered', disputeEscalatedAt: null } })
    const results = await Promise.allSettled([
      transitionOrderStatus({ orderId: order.id, toStatus: 'closed', actorRole: 'admin' }),
      ...Array.from({ length: 4 }, (_, i) =>
        api.post(m(`/tickets/${ticketNo}/messages`)).set(owner.h).set('Idempotency-Key', key()).field('body', `并发 ${i}`).field('internal', 'true')),
    ])
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true)
    ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo } })
    expect(await prisma.supportTicketMessage.count({ where: { ticketId: ticket.id, eventCode: 'order_closed' } })).toBe(1)
  })

  it('does not miss an escalation committed while a conversation is being opened', async () => {
    const { buyer, order } = await world()
    await prisma.order.update({ where: { id: order.id }, data: { status: 'disputed' } })
    let release!: () => void
    let held!: () => void
    const holding = new Promise<void>((r) => { held = r })
    // The order side has already looked for conversations (none yet) and holds the Order row.
    const orderTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} FOR UPDATE`
      await tx.order.update({ where: { id: order.id }, data: { disputeEscalatedAt: new Date() } })
      await appendOrderEventToConversations(tx, order.id, 'dispute_escalated')
      held()
      await new Promise<void>((r) => { release = r })
    }, { timeout: 20_000 })
    await holding
    // supertest is lazy: .then() sends the request now, while the Order row is still held.
    const opening = open(buyer.h, order.id).then((res) => res)
    // Barrier, not a sleep: the create must already be queued on the Order row lock.
    expect((await waitForOrderLockWaiter()).some((q) => q.includes('FOR SHARE'))).toBe(true)
    release()
    await orderTx
    const res = await opening
    expect(res.status).toBe(201)
    const created = res.body
    expect(created.escalatedAt).not.toBeNull()
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { ticketNo: created.ticketNo } })).escalatedByRole).toBe('system')
  })
})
