import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import { api, authHeader, createTestProduct, createTestUser, loginAs } from './helpers.js'
import { expectOpenApiRequest, expectOpenApiResponse } from './openapiContract.js'
import { listHistory, persistActorBatch, purgeExpiredHistory, removeHistory } from '../modules/browsingHistory/persistence.js'
import { HistoryQueue } from '../modules/browsingHistory/queue.js'
import { getHistoryQueue, processHistoryMessages, stopHistoryWorker } from '../modules/browsingHistory/worker.js'
import { verifyContext } from '../modules/browsingHistory/tokens.js'

const path = '/api/me/browsing-history'
const validTestKey = 'b7'.repeat(32)
const redisUrl = process.env.TEST_HISTORY_REDIS_URL
if (redisUrl && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(redisUrl).hostname)) {
  throw new Error('TEST_HISTORY_REDIS_URL must be a disposable loopback Redis instance')
}
const defaultConfiguration = { ...config.browsingHistory }
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

beforeEach(() => {
  Object.assign(config.browsingHistory, {
    mode: 'read-only', tokenKey: validTestKey, queueUrl: undefined, queuePrefix: 'test:views:' + randomUUID(),
  })
})
afterEach(async () => {
  await stopHistoryWorker()
  Object.assign(config.browsingHistory, defaultConfiguration)
})

async function buyer(name: string) {
  const email = name + '@history.test.local'
  const password = 'test-only-123'
  const { user } = await createTestUser(email, password)
  const { accessToken } = await loginAs(email, password)
  return { user, email, password, auth: authHeader(accessToken) }
}

function view(userId: number, productId: number, generation = 0n, msAgo = 60_000) {
  return { userId, productId, generation, viewedAt: new Date(Date.now() - msAgo) }
}

async function seedProducts(template: Awaited<ReturnType<typeof createTestProduct>>, count: number) {
  return prisma.product.createManyAndReturn({
    data: Array.from({ length: count }, (_, i) => ({
      name: '历史-夹具-' + i, type: template.type, price: template.price,
      status: 'active', categoryId: template.categoryId, deliveryMode: 'manual_service', stock: 2,
    })),
    select: { id: true },
  })
}

describe('账号历史 / PostgreSQL', () => {
  it('guest/off cannot read or write, with non-cacheable headers even on rejected requests', async () => {
    await api.get(path).expect('Cache-Control', 'private, no-store').expect(401)
    await api.post(path).send({ payload: 'x'.repeat(2500) }).expect('Cache-Control', 'private, no-store').expect(413)
    await api.post(path).send({ productId: 1, context: 'x'.repeat(50) }).expect(401)
    const actor = await buyer('off')
    expect((await api.get('/api/config/registry').set(actor.auth).expect(200)).body.capabilities.browsingHistory).toBe(true)
    expect((await api.get('/api/config/registry').expect(200)).body.capabilities.browsingHistory).toBe(false)
    config.browsingHistory.mode = 'off'
    expect((await api.get('/api/config/registry').set(actor.auth).expect(200)).body.capabilities.browsingHistory).toBe(false)
    config.browsingHistory.queueUrl = 'redis://127.0.0.1:1'
    expect(getHistoryQueue()).toBeNull()
    const budgetBefore = await api.get('/api/products').set(actor.auth).expect(200)
    await api.get(path + '/context').set(actor.auth).expect(404).expect('Cache-Control', 'private, no-store')
    await api.get(path).set(actor.auth).expect(404).expect('Cache-Control', 'private, no-store')
    const budgetAfter = await api.get('/api/products').set(actor.auth).expect(200)
    expect(Number(budgetAfter.headers['ratelimit-remaining'])).toBe(Number(budgetBefore.headers['ratelimit-remaining']) - 1)
  })

  it('same account in separate sessions sees only real current card data; another account sees none', async () => {
    const first = await buyer('phone')
    const other = await buyer('unrelated')
    const desktop = authHeader((await loginAs(first.email, first.password)).accessToken)
    const product = await createTestProduct('仅登录会员商品签名', 200)
    await prisma.product.update({ where: { id: product.id }, data: { visibility: 'members_only' } })
    await persistActorBatch(first.user.id, [view(first.user.id, product.id)])
    // The established storefront summary reads the Product projection; a
    // normal pricing edit updates both it and the Offer in the same transaction.
    await prisma.$transaction([
      prisma.product.update({ where: { id: product.id }, data: { price: 330 } }),
      prisma.offer.updateMany({ where: { productId: product.id }, data: { price: 330 } }),
    ])
    const context = await api.get(path + '/context').set(first.auth).expect(200)
    expectOpenApiResponse(context, 'GET', path + '/context')
    const sameUser = await api.get(path).set(desktop).expect(200).expect('Cache-Control', 'private, no-store')
    expectOpenApiResponse(sameUser, 'GET', path)
    expect(sameUser.body.items).toMatchObject([{ product: { id: product.id, price: 330 } }])
    expect(sameUser.body.items[0].product).not.toHaveProperty('description')
    expect(await api.get(path).set(other.auth).expect(200).then(r => r.body.items)).toEqual([])
    const stolen = { productId: product.id, context: sameUser.body.context }
    expectOpenApiRequest(stolen, 'DELETE', path)
    await api.delete(path).set(other.auth).send(stolen).expect(409)
    await api.delete(path).set(first.auth).send({
      context: 'notanumber.1999999999999.' + 's'.repeat(43),
    }).expect(409)
    expect(await prisma.browsingHistoryItem.count()).toBe(1)
    await prisma.product.update({ where: { id: product.id }, data: { status: 'inactive' } })
    expect(await api.get(path).set(desktop).expect(200).then(r => r.body.items)).toEqual([])
    expect((await api.get(path).set(desktop).expect(200)).text).not.toContain('仅登录会员商品签名')
    await api.post(path).set(desktop).send(stolen).expect(503)
  })

  it('delayed PostgreSQL writes cannot resurrect single deletions or a clear in either order', async () => {
    const actor = await buyer('race')
    const one = await createTestProduct('甲', 100)
    const two = await createTestProduct('乙', 100)
    const uid = actor.user.id
    const events = [view(uid, one.id), view(uid, two.id)]
    const old = await api.get(path + '/context').set(actor.auth).expect(200)
    await persistActorBatch(uid, events)
    const gone = await api.delete(path).set(actor.auth).send({ productId: one.id, context: old.body.context }).expect(200)
    expectOpenApiResponse(gone, 'DELETE', path)
    expect(verifyContext(uid, gone.body.context)).toBe(1n)
    await persistActorBatch(uid, events)
    expect((await listHistory(uid, { limit: 12 })).items.map(row => row.product.id)).toEqual([two.id])
    // These race independently, with real PG row locks and commit boundaries.
    await Promise.all([
      removeHistory(uid, 1n),
      persistActorBatch(uid, [view(uid, one.id, 1n), view(uid, two.id, 1n)]),
    ])
    expect(await prisma.browsingHistoryItem.count({ where: { userId: uid } })).toBe(0)
    expect((await prisma.browsingHistoryState.findUniqueOrThrow({ where: { userId: uid } })).generation).toBe(2n)
    await persistActorBatch(uid, [view(uid, one.id, 2n)])
    expect((await listHistory(uid, { limit: 12 })).items.map(row => row.product.id)).toEqual([one.id])
    await api.delete(path).set(actor.auth).send({ context: old.body.context }).expect(409)
  })

  it('stable equal-time keyset is opaque, filtered before serialization, bound to actor and version', async () => {
    const actor = await buyer('cursor')
    const other = await buyer('cursor-other')
    const template = await createTestProduct('base', 100)
    const records = await seedProducts(template, 6)
    const at = new Date(Date.now() - 2000)
    await persistActorBatch(actor.user.id, records.map(({ id }) => ({ ...view(actor.user.id, id), viewedAt: at })))
    const newest = records.sort((a, b) => b.id - a.id)[0]
    await prisma.product.update({ where: { id: newest.id }, data: { archivedAt: new Date() } })
    const page1 = (await api.get(path).set(actor.auth).query({ limit: 1 }).expect(200)).body
    expect(page1.items).toEqual([])
    expect(page1.nextCursor).toEqual(expect.any(String))
    expect(Buffer.from(page1.nextCursor, 'base64url').toString()).not.toContain('lastViewedAt')
    const same = await api.get(path).set(actor.auth).query({ limit: 2, cursor: page1.nextCursor }).expect(200)
    expect(same.body.items.map((r: { product: {id: number} }) => r.product.id))
      .toEqual(records.slice(1, 3).map(x => x.id))
    await api.get(path).set(other.auth).query({ cursor: page1.nextCursor }).expect(400)
    await api.get(path).set(actor.auth).query({ cursor: page1.nextCursor + 'r' }).expect(400)
    await api.delete(path).set(actor.auth).send({ context: page1.context }).expect(200)
    await api.get(path).set(actor.auth).query({ cursor: page1.nextCursor }).expect(409)
  })

  it('caps physical rows, exposes at most 50 over all pages, and ages out without relying on cleanup', async () => {
    const actor = await buyer('cap')
    const template = await createTestProduct('base', 100)
    const ids = await seedProducts(template, 103)
    for (let offset = 0; offset < ids.length; offset += 16) {
      await persistActorBatch(actor.user.id, ids.slice(offset, offset + 16).map(record => view(actor.user.id, record.id)))
    }
    expect(await prisma.browsingHistoryItem.count()).toBe(100)
    let cursor: string | undefined
    let total = 0
    do {
      const page = await listHistory(actor.user.id, { cursor, limit: 12 })
      total += page.items.length
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(total).toBe(50)
    const first = await prisma.browsingHistoryItem.findFirstOrThrow()
    await prisma.browsingHistoryItem.update({
      where: { userId_productId: { userId: first.userId, productId: first.productId } },
      data: { lastViewedAt: new Date(Date.now() - 31 * DAY) },
    })
    expect(await purgeExpiredHistory(1)).toBe(1)
    expect(await prisma.browsingHistoryItem.count()).toBe(99)
  })
})

if (!redisUrl) console.info('[history integration] TEST_HISTORY_REDIS_URL is absent; real Streams tests skipped')
describe.skipIf(!redisUrl)('专用 Redis Streams → PostgreSQL', () => {
  async function provision() {
    Object.assign(config.browsingHistory, { mode: 'queued', queueUrl: redisUrl, queueMaxEntries: 2 })
    const queue = getHistoryQueue()!
    await expect.poll(() => queue.verify().then(() => true, () => false), { timeout: 3000 }).toBe(true)
    await queue.ensureGroup()
    return queue
  }

  it('atomically dedups; queues distinct products; refuses to trim pending when full', async () => {
    const queue = await provision()
    const actor = await buyer('queue')
    const one = await createTestProduct('队列甲')
    const two = await createTestProduct('队列乙')
    const three = await createTestProduct('队列丙')
    const context = (await api.get(path + '/context').set(actor.auth).expect(200)).body.context
    const body = { productId: one.id, context }
    expectOpenApiRequest(body, 'POST', path)
    await Promise.all([api.post(path).set(actor.auth).send(body).expect(202), api.post(path).set(actor.auth).send(body).expect(202)])
    await api.post(path).set(actor.auth).send({ productId: two.id, context }).expect(202)
    expect(await prisma.browsingHistoryItem.count()).toBe(0)
    const batch = await queue.next('first-consumer')
    expect(batch).toHaveLength(2)
    await api.post(path).set(actor.auth).send({ productId: three.id, context }).expect(503)
    expect((await queue.stats()).length).toBe(2)
    await processHistoryMessages(queue, 'first-consumer', batch, Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(2)
    expect((await queue.stats()).length).toBe(0)
    // A refused publish must not leave a dedup key which blocks safe retry.
    await api.post(path).set(actor.auth).send({ productId: three.id, context }).expect(202)
    expect((await queue.stats()).length).toBe(1)
    await processHistoryMessages(queue, 'first-consumer', await queue.next('first-consumer'), Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(3)
  })

  it('recovers pending after simulated worker death and replays commit-before-ACK without rewinding', async () => {
    const first = await provision()
    const next = new HistoryQueue(redisUrl!, config.browsingHistory.queuePrefix, 2)
    try {
      await expect.poll(() => next.verify().then(() => true, () => false), { timeout: 3000 }).toBe(true)
      const actor = await buyer('reclaim')
      const product = await createTestProduct('重投')
      const uid = actor.user.id
      await first.enqueue(uid, product.id, 0n)
      const original = await first.next('crashed-process')
      expect(original).toHaveLength(1)
      const later = new Date()
      await persistActorBatch(uid, [{ ...view(uid, product.id), viewedAt: later }])
      first.disconnect() // crash/restart boundary: no acknowledge from the original process
      const claimed = await next.recover('new-process', '0-0', 0)
      expect(claimed.entries.map(row => row[0])).toEqual(original.map(row => row[0]))
      expect(await next.acknowledge('crashed-process', original.map(row => row[0]))).toBe(0)
      await processHistoryMessages(next, 'new-process', claimed.entries, Date.now())
      const surviving = await prisma.browsingHistoryItem.findMany()
      expect(surviving).toHaveLength(1)
      expect(surviving[0].lastViewedAt.getTime()).toBe(later.getTime())
      expect((await next.stats()).length).toBe(0)
    } finally { next.disconnect() }
  })

  it('consumes late old events after deletion but preserves new views, and is read-only on Redis failure', async () => {
    const queue = await provision()
    const actor = await buyer('queued-delete')
    const product = await createTestProduct('删除后不复活')
    const uid = actor.user.id
    const initial = (await api.get(path + '/context').set(actor.auth).expect(200)).body.context
    await api.post(path).set(actor.auth).send({ productId: product.id, context: initial }).expect(202)
    const { context } = (await api.delete(path).set(actor.auth).send({ context: initial }).expect(200)).body
    await processHistoryMessages(queue, 'worker', await queue.next('worker'), Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(0)
    await api.post(path).set(actor.auth).send({ productId: product.id, context }).expect(202)
    await processHistoryMessages(queue, 'worker', await queue.next('worker'), Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(1)
    queue.disconnect()
    await api.post(path).set(actor.auth).send({ productId: product.id, context }).expect(503)
    await api.get(path).set(actor.auth).expect(200)
    await api.delete(path).set(actor.auth).send({ context }).expect(200)
    expect(await prisma.browsingHistoryItem.count()).toBe(0)
  })
})
